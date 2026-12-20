// Chain access for the app: typed contract clients (spec read from chain),
// classic transactions, events, and live mainnet oracle readings.
import {
  Account,
  Address,
  Asset,
  BASE_FEE,
  Contract,
  Keypair,
  Operation,
  TransactionBuilder,
  contract,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { MAINNET, NETWORK } from "./config.js";

export const server = new rpc.Server(NETWORK.rpcUrl);
const mainnet = new rpc.Server(MAINNET.rpcUrl);

// ---------------------------------------------------------------------------
// Contract clients. The spec is fetched from chain once per contract.
// ---------------------------------------------------------------------------

const specs = new Map();
async function baseClient(contractId) {
  if (!specs.has(contractId)) {
    specs.set(
      contractId,
      contract.Client.from({ contractId, rpcUrl: NETWORK.rpcUrl, networkPassphrase: NETWORK.networkPassphrase }),
    );
  }
  return specs.get(contractId);
}

/**
 * The SDK returns a contract error as an `Err` value instead of throwing, and
 * drops its number. Throw instead, keeping "Error(Contract, #N)" from the raw
 * simulation so `explain` can map it.
 */
export function resultOf(tx) {
  const r = tx.result;
  if (r && typeof r.isErr === "function") {
    if (r.isErr()) {
      const code = /Error\(Contract, #\d+\)/.exec(String(tx.simulation?.error ?? ""))?.[0];
      throw new Error([r.unwrapErr()?.message || "Contract error", code && `[${code}]`].filter(Boolean).join(" "));
    }
    return r.unwrap();
  }
  return r;
}

/** Simulate a read-only call. */
export async function view(contractId, method, args = {}) {
  const c = await baseClient(contractId);
  return resultOf(await c[method](args));
}

/**
 * Sign (with the connected wallet) and send a contract call.
 * Returns `{ result, hash }`. A call that would change nothing is not sent.
 */
export async function send(contractId, method, args, wallet) {
  const base = await baseClient(contractId);
  const c = new contract.Client(base.spec, {
    ...base.options,
    publicKey: wallet.address,
    signTransaction: wallet.signTransaction,
  });
  const tx = await c[method](args);
  if (tx.isReadCall) return { result: resultOf(tx), hash: null };
  const sent = await tx.signAndSend();
  return { result: sent.result, hash: sent.sendTransactionResponse?.hash };
}

// ---------------------------------------------------------------------------
// Classic transactions (trustlines) and balances
// ---------------------------------------------------------------------------

/** Does `address` have a trustline to code:issuer? (reads the ledger entry directly) */
export async function trustlineExists(address, code, issuer) {
  const key = xdr.LedgerKey.trustline(
    new xdr.LedgerKeyTrustLine({
      accountId: Keypair.fromPublicKey(address).xdrAccountId(),
      asset: new Asset(code, issuer).toTrustLineXDRObject(),
    }),
  );
  const res = await server.getLedgerEntries(key);
  return res.entries.length > 0;
}

export async function accountExists(address) {
  return server.getAccount(address).then(
    () => true,
    () => false,
  );
}

export async function addTrustline(wallet, code, issuer) {
  const source = await server.getAccount(wallet.address);
  const tx = new TransactionBuilder(source, { fee: BASE_FEE, networkPassphrase: NETWORK.networkPassphrase })
    .addOperation(Operation.changeTrust({ asset: new Asset(code, issuer) }))
    .setTimeout(60)
    .build();
  const { signedTxXdr } = await wallet.signTransaction(tx.toXDR(), {
    networkPassphrase: NETWORK.networkPassphrase,
    address: wallet.address,
  });
  const signed = TransactionBuilder.fromXDR(signedTxXdr, NETWORK.networkPassphrase);
  const sent = await server.sendTransaction(signed);
  if (sent.status === "ERROR") throw new Error("The network rejected the trustline transaction.");
  const done = await server.pollTransaction(sent.hash, { attempts: 30 });
  if (done.status !== "SUCCESS") throw new Error(`Trustline transaction ${done.status.toLowerCase()}.`);
  return sent.hash;
}

export async function tokenBalance(tokenId, address) {
  try {
    return await view(tokenId, "balance", { id: address });
  } catch {
    return 0n;
  }
}

export const fundWithFriendbot = (address) => server.requestAirdrop(address);

// ---------------------------------------------------------------------------
// Events: the pool's history (testnet RPC keeps about a week)
// ---------------------------------------------------------------------------

// The RPC scans a limited ledger range per request, so a page can be empty
// even when later ledgers hold events: follow the cursor until it reaches the
// chain tip. The cursor is kept per pool, so refreshes only fetch new events.
const eventCache = new Map(); // poolId → { events, cursor }
const cursorLedger = (cursor) => Number(BigInt(cursor.split("-")[0]) >> 32n);

export async function poolEvents(poolId, { ledgers = 17_280 * 7 } = {}) {
  const filters = [{ type: "contract", contractIds: [poolId] }];
  const cached = eventCache.get(poolId) ?? { events: [], cursor: null };
  let request;
  if (cached.cursor) {
    request = { cursor: cached.cursor, filters, limit: 500 };
  } else {
    const health = await server.getHealth();
    request = { startLedger: Math.max(health.oldestLedger + 1, health.latestLedger - ledgers), filters, limit: 500 };
  }
  const events = [...cached.events];
  let cursor = cached.cursor;
  for (let page = 0; page < 40; page++) {
    const res = await server.getEvents(request);
    for (const e of res.events) {
      events.push({
        name: scValToNative(e.topic[0]),
        topics: e.topic.slice(1).map(scValToNative),
        data: scValToNative(e.value),
        ledger: e.ledger,
        at: new Date(e.ledgerClosedAt),
        hash: e.txHash,
      });
    }
    const done = !res.cursor || res.cursor === cursor || cursorLedger(res.cursor) >= res.latestLedger;
    cursor = res.cursor ?? cursor;
    if (done) break;
    request = { cursor, filters, limit: 500 };
  }
  eventCache.set(poolId, { events, cursor });
  return events;
}

// ---------------------------------------------------------------------------
// Live mainnet oracle readings (simulation only: nothing is signed or sent)
// ---------------------------------------------------------------------------

function assetScVal(asset) {
  if (asset.Other) return xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Other"), xdr.ScVal.scvSymbol(asset.Other)]);
  return xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Stellar"), new Address(asset.Stellar).toScVal()]);
}

export async function mainnetPrice({ oracle, asset, decimals }) {
  const probe = new Account(Keypair.random().publicKey(), "0");
  const tx = new TransactionBuilder(probe, { fee: BASE_FEE, networkPassphrase: MAINNET.networkPassphrase })
    .addOperation(new Contract(oracle).call("lastprice", assetScVal(asset)))
    .setTimeout(30)
    .build();
  const sim = await mainnet.simulateTransaction(tx);
  if (!sim.result) throw new Error("no result");
  const v = scValToNative(sim.result.retval);
  if (!v) return null;
  return { price: Number(v.price) / 10 ** decimals, timestamp: Number(v.timestamp) };
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

const POOL_ERRORS = {
  2: "The pool is watching or has triggered, so it isn't selling cover or taking deposits.",
  3: "Enter a valid amount.",
  4: "That duration is outside the pool's limits.",
  5: "The pool doesn't have enough free capital for this much cover.",
  6: "Too soon: the pool was observed less than an interval ago.",
  7: "No such policy.",
  8: "This policy can't be settled yet.",
  9: "This policy is already settled.",
  10: "Request a withdrawal first.",
  11: "The withdrawal cooldown hasn't passed yet.",
  12: "Withdrawals are paused while a possible depeg is being watched.",
  13: "Not enough free capital: the rest backs active cover.",
  14: "You don't have that many shares.",
  16: "Your withdrawal request expired. Request again.",
  1: "Invalid configuration.",
};

/**
 * A readable message for a failed call. `kind` says which contract errors to
 * expect: "spend" (buy/deposit: token errors come first), "faucet", or "pool".
 */
export function explain(err, kind = "pool") {
  const msg = String(err?.message ?? err);
  const code = Number(/Error\(Contract, #(\d+)\)/.exec(msg)?.[1]);
  if (/passphrase|wrong network|network mismatch|different network/i.test(msg) && !code) return "Your wallet is on another network. Switch it to Testnet and try again.";
  if (/rejected|declined|denied|cancel/i.test(msg)) return "You declined the request in your wallet.";
  if (kind === "faucet" && code === 1) return "You already got test USDC in the last hour.";
  if (kind === "spend" && code === 10) return "Your TUSDC balance is too low.";
  if (kind === "spend" && code === 13) return "Add the TUSDC trustline first.";
  if (code && POOL_ERRORS[code]) return POOL_ERRORS[code];
  return msg.length > 240 ? msg.slice(0, 240) + "…" : msg;
}
