// Contract IDs come from the deploy scripts' output, never hand-copied.
import app from "../../deployments/app.json";

// The last `npm run demo` run, if there is one: shown as a finished market.
const demos = import.meta.glob("../../deployments/demo-latest.json", { eager: true, import: "default" });
const demo = Object.values(demos)[0];

export const NETWORK = {
  rpcUrl: app.rpcUrl,
  networkPassphrase: app.networkPassphrase,
  explorer: "https://stellar.expert/explorer/testnet",
};

/** Live mainnet readings for the Markets header (read-only, nothing is sent). */
export const MAINNET = {
  rpcUrl: "https://mainnet.sorobanrpc.com",
  networkPassphrase: "Public Global Stellar Network ; September 2015",
  explorer: "https://stellar.expert/explorer/public",
  usdc: [
    {
      name: "Reflector CEX/DEX",
      oracle: "CAFJZQWSED6YAWZU3GWRTOCNPPCGBN32L7QV43XX5LZLFTK6JLN34DLN",
      asset: { Other: "USDC" },
      decimals: 14,
    },
    {
      name: "RedStone",
      oracle: "CBMGLKUQZVSAIL5CPDDAWSUY7MAKXISHMOZEVLMBUWBMFGHRJSR4WYRF",
      asset: { Stellar: "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75" },
      decimals: 8,
    },
  ],
};

export const CONFIG = app.config;
export const MARKETS = app.markets.map((m) => ({ ...m, live: true, config: app.config }));

if (demo) {
  MARKETS.push({
    symbol: "USDC",
    name: `Demo run, ${demo.createdAt.slice(0, 10)}`,
    pool: demo.contracts.pool,
    guard: demo.contracts.guard,
    collateral: demo.contracts.tusdc,
    collateralCode: "TUSDC",
    sources: [
      { id: demo.contracts.reflector, name: "Reflector (CEX/DEX)", kind: "real" },
      { id: demo.contracts.feedA, name: "Scripted feed A", kind: "scripted" },
      { id: demo.contracts.feedB, name: "Scripted feed B", kind: "scripted" },
    ],
    config: demo.config,
    live: false,
    proof: demo.proof,
  });
}

export const txUrl = (hash) => `${NETWORK.explorer}/tx/${hash}`;
export const contractUrl = (id) => `${NETWORK.explorer}/contract/${id}`;
export const accountUrl = (id) => `${NETWORK.explorer}/account/${id}`;
