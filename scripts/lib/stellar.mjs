// Shared helpers for PegShield scripts: testnet accounts, wasm upload, deploy,
// contract calls, and explorer links. Testnet only.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  Account,
  Address,
  Asset,
  BASE_FEE,
  Contract,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  contract,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";

export const ROOT = resolve(import.meta.dirname, "..", "..");
export const NET = {
  rpcUrl: process.env.STELLAR_RPC_URL ?? "https://soroban-testnet.stellar.org",
  networkPassphrase: Networks.TESTNET,
  explorer: "https://stellar.expert/explorer/testnet",
};
export const server = new rpc.Server(NET.rpcUrl);

export const txLink = (hash) => `${NET.explorer}/tx/${hash}`;
export const contractLink = (id) => `${NET.explorer}/contract/${id}`;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const ts = () => new Date().toISOString().slice(11, 19);
export const log = (...a) => console.log(`[${ts()}]`, ...a);

/** USDC-style amounts: 7 decimals. */
export const units = (n) => BigInt(Math.round(n * 1e7));
export const fmt = (stroops) => (Number(stroops) / 1e7).toLocaleString("en-US", { maximumFractionDigits: 2 });

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------

const ACCOUNTS_FILE = join(ROOT, ".demo", "accounts.json");

/**
 * Load (or create) named testnet keypairs, saved in `.demo/accounts.json`
 * (git-ignored), and make sure each exists on testnet via Friendbot.
 */
export async function loadAccounts(names) {
  const saved = existsSync(ACCOUNTS_FILE) ? JSON.parse(readFileSync(ACCOUNTS_FILE, "utf8")) : {};
  const out = {};
  for (const name of names) {
    if (!saved[name]) saved[name] = Keypair.random().secret();
    out[name] = Keypair.fromSecret(saved[name]);
  }
  mkdirSync(dirname(ACCOUNTS_FILE), { recursive: true });
  writeFileSync(ACCOUNTS_FILE, JSON.stringify(saved, null, 2));
  for (const name of names) await ensureFunded(out[name]);
  return out;
}

export async function ensureFunded(kp) {
  try {
    await server.getAccount(kp.publicKey());
  } catch {
    await withRetry(() => server.requestAirdrop(kp.publicKey()), "friendbot");
  }
}

// ---------------------------------------------------------------------------
// Transactions
// ---------------------------------------------------------------------------

async function withRetry(fn, what, tries = 4) {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      // A contract error is deterministic: retrying will not help.
      if (i >= tries || /Error\(Contract, #/.test(String(e?.message))) throw e;
      log(`  retrying ${what} (${e.message ?? e})`);
      await sleep(2000 * i);
    }
  }
}

/** Build, (prepare), sign, send and wait for one transaction. Returns { hash, returnValue }. */
export async function submit(kp, operations, { soroban = false } = {}) {
  return withRetry(async () => {
    const source = await server.getAccount(kp.publicKey());
    let tx = new TransactionBuilder(source, { fee: BASE_FEE, networkPassphrase: NET.networkPassphrase })
      .setTimeout(60);
    for (const op of operations) tx = tx.addOperation(op);
    tx = tx.build();
    if (soroban) tx = await server.prepareTransaction(tx);
    tx.sign(kp);
    const sent = await server.sendTransaction(tx);
    if (sent.status === "ERROR") throw new Error(`send failed: ${JSON.stringify(sent.errorResult)}`);
    const done = await server.pollTransaction(sent.hash, { attempts: 30 });
    if (done.status !== "SUCCESS") throw new Error(`tx ${sent.hash} ${done.status}`);
    return {
      hash: sent.hash,
      returnValue: done.returnValue ? scValToNative(done.returnValue) : undefined,
    };
  }, "transaction");
}

/** Upload a wasm file unless that exact code is already on-chain. Returns its hex hash. */
export async function uploadWasm(kp, file) {
  const wasm = readFileSync(join(ROOT, "wasm", file));
  const hash = createHash("sha256").update(wasm).digest("hex");
  try {
    await server.getContractWasmByHash(hash, "hex");
  } catch {
    await submit(kp, [Operation.uploadContractWasm({ wasm })], { soroban: true });
  }
  return hash;
}

const signer = (kp) => ({
  publicKey: kp.publicKey(),
  ...contract.basicNodeSigner(kp, NET.networkPassphrase),
});

/** Deploy a contract from an uploaded wasm hash, calling its constructor with `args`. */
export async function deploy(kp, wasmHash, args) {
  const tx = await contract.Client.deploy(args, {
    wasmHash,
    rpcUrl: NET.rpcUrl,
    networkPassphrase: NET.networkPassphrase,
    ...signer(kp),
  });
  const sent = await tx.signAndSend();
  return { id: sent.result.options.contractId, hash: sent.sendTransactionResponse?.hash };
}

/**
 * The SDK returns a contract error as an `Err` value instead of throwing, and
 * drops its number. Throw instead, keeping "Error(Contract, #N)" from the raw
 * simulation (callers match on it, e.g. the keeper's TooSoon check).
 */
function resultOf(tx) {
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

/**
 * A typed client for one of our contracts, built from the local wasm spec and
 * signing as `kp`. `call(name, args)` signs and sends; `view(name, args)` only simulates.
 */
export async function client(file, contractId, kp) {
  const c = await contract.Client.fromWasm(readFileSync(join(ROOT, "wasm", file)), {
    contractId,
    rpcUrl: NET.rpcUrl,
    networkPassphrase: NET.networkPassphrase,
    ...signer(kp),
  });
  return {
    id: contractId,
    async view(method, args = {}) {
      const tx = await withRetry(() => c[method](args), `${method} (simulate)`);
      return resultOf(tx);
    },
    async call(method, args = {}) {
      return withRetry(async () => {
        const tx = await c[method](args);
        // Nothing to write (e.g. observe() on a pool that already triggered): no tx to send.
        if (tx.isReadCall) return { result: resultOf(tx), hash: undefined };
        const sent = await tx.signAndSend();
        return { result: sent.result, hash: sent.sendTransactionResponse?.hash };
      }, method);
    },
  };
}

// ---------------------------------------------------------------------------
// Test collateral: a classic asset + its Stellar Asset Contract (SAC)
// ---------------------------------------------------------------------------

/** Issue `code` from `issuer`, deploy its SAC (if needed) and return the SAC id. */
export async function deployTestAsset(issuer, code) {
  const asset = new Asset(code, issuer.publicKey());
  const id = asset.contractId(NET.networkPassphrase);
  const exists = await server
    .getContractData(id, xdr.ScVal.scvLedgerKeyContractInstance(), rpc.Durability.Persistent)
    .then(() => true, () => false);
  if (!exists) {
    await submit(issuer, [Operation.createStellarAssetContract({ asset })], { soroban: true });
  }
  return { asset, id };
}

export async function trust(kp, asset) {
  return submit(kp, [Operation.changeTrust({ asset })]);
}

/** Call a SAC function (they have no wasm spec), signing as `kp`. */
export async function sacCall(kp, sacId, method, args) {
  return submit(kp, [new Contract(sacId).call(method, ...args)], { soroban: true });
}

export async function sacBalance(sacId, who) {
  // Simulation doesn't check the source account, so a throwaway one will do.
  const probe = new Account(Keypair.random().publicKey(), "0");
  const tx = new TransactionBuilder(probe, { fee: BASE_FEE, networkPassphrase: NET.networkPassphrase })
    .addOperation(new Contract(sacId).call("balance", new Address(who).toScVal()))
    .setTimeout(30)
    .build();
  const sim = await server.simulateTransaction(tx);
  return sim.result ? scValToNative(sim.result.retval) : 0n;
}

export const i128 = (n) => nativeToScVal(BigInt(n), { type: "i128" });
export const addr = (a) => new Address(a).toScVal();
