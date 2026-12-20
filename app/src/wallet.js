// Two ways to sign:
//  - a real wallet through Stellar Wallets Kit (Varial, formerly Freighter; xBull; Lobstr; ...),
//    loaded only when chosen, because it is large;
//  - a "demo wallet": a testnet-only key kept in this browser's localStorage,
//    so anyone can try the app without installing anything.
import { Keypair, contract } from "@stellar/stellar-sdk";
import { NETWORK } from "./config.js";
import { accountExists, fundWithFriendbot } from "./stellar.js";

const DEMO_KEY = "pegshield.demoWallet.v1";
const KIND_KEY = "pegshield.walletKind.v1";

export async function connectDemoWallet() {
  let secret = localStorage.getItem(DEMO_KEY);
  if (!secret) {
    secret = Keypair.random().secret();
    localStorage.setItem(DEMO_KEY, secret);
  }
  const kp = Keypair.fromSecret(secret);
  if (!(await accountExists(kp.publicKey()))) await fundWithFriendbot(kp.publicKey());
  localStorage.setItem(KIND_KEY, "demo");
  const signer = contract.basicNodeSigner(kp, NETWORK.networkPassphrase);
  return { kind: "demo", label: "Demo wallet", address: kp.publicKey(), signTransaction: signer.signTransaction };
}

let kitReady;
async function kit() {
  kitReady ??= (async () => {
    const [{ StellarWalletsKit }, { defaultModules }] = await Promise.all([
      import("@creit.tech/stellar-wallets-kit/sdk"),
      import("@creit.tech/stellar-wallets-kit/modules/utils"),
    ]);
    StellarWalletsKit.init({ modules: defaultModules(), network: NETWORK.networkPassphrase });
    return StellarWalletsKit;
  })();
  return kitReady;
}

export async function connectKitWallet() {
  const Kit = await kit();
  const { address } = await Kit.authModal();
  // A new wallet account doesn't exist on testnet until it holds XLM, and every
  // transaction needs its source account. Friendbot gives free test XLM.
  if (!(await accountExists(address))) await fundWithFriendbot(address);
  localStorage.setItem(KIND_KEY, "kit");
  return {
    kind: "kit",
    label: Kit.selectedModule?.productName ?? "Wallet",
    address,
    signTransaction: (xdr, opts = {}) =>
      Kit.signTransaction(xdr, { networkPassphrase: NETWORK.networkPassphrase, address, ...opts }),
  };
}

/** Reconnect the demo wallet silently on reload (a real wallet asks again). */
export async function restoreWallet() {
  if (localStorage.getItem(KIND_KEY) === "demo" && localStorage.getItem(DEMO_KEY)) return connectDemoWallet();
  return null;
}

export async function disconnect(wallet) {
  localStorage.removeItem(KIND_KEY);
  if (wallet?.kind === "kit") await (await kit()).disconnect().catch(() => {});
}
