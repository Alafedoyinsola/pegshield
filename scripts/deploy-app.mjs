// Deploys the long-lived testnet contracts the web app points at, and writes
// deployments/app.json (which the app imports).
//
//   npm run deploy:app            refuses if deployments/app.json already exists
//   npm run deploy:app -- --force deploy a new set anyway
//
// Unlike `npm run demo` (fresh contracts, fast timings, one story), this set
// stays up: a seeded pool, a faucet that is the only minter of the test
// collateral, and timings a person can follow by clicking (minutes, not hours).
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  NET,
  ROOT,
  addr,
  client,
  contractLink,
  deploy,
  deployTestAsset,
  i128,
  loadAccounts,
  log,
  sacCall,
  trust,
  units,
  uploadWasm,
} from "./lib/stellar.mjs";
import { USDC_KEY, setFeeds } from "./replay.mjs";

const OUT = join(ROOT, "deployments", "app.json");
const REFLECTOR_TESTNET = "CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63";

export const APP_CONFIG = {
  strike: 970_000n,
  min_agree: 2,
  observe_interval: 60n,
  trigger_window: 600n, // a depeg must last 10 minutes
  min_observations: 5,
  activation_delay: 300n, // cover starts 5 minutes after purchase
  min_duration: 3_600n,
  max_duration: 90n * 86_400n,
  min_cover: units(10),
  max_loss_bps: 3_000,
  base_apr_bps: 200,
  kink_util_bps: 8_000,
  kink_apr_bps: 1_500,
  max_apr_bps: 5_000,
  lp_cooldown: 600n,
};
const FAUCET_DRIP = units(10_000);
const FAUCET_COOLDOWN = 3_600n;
const SEED_LP = units(250_000);

if (existsSync(OUT) && !process.argv.includes("--force")) {
  console.error("deployments/app.json exists. Use --force to deploy a new set.");
  process.exit(1);
}

const { appAdmin: admin } = await loadAccounts(["appAdmin"]);
const me = admin.publicKey();
log(`admin ${me}`);

const hashes = {
  scenarioFeed: await uploadWasm(admin, "scenario_feed.wasm"),
  pegOracle: await uploadWasm(admin, "peg_oracle.wasm"),
  coverPool: await uploadWasm(admin, "cover_pool.wasm"),
  testFaucet: await uploadWasm(admin, "test_faucet.wasm"),
};

// Test collateral, from a fresh issuer each deployment: the issuer mints the
// seed capital, then hands the mint right to the faucet for good.
const issuerName = `appIssuer${Date.now()}`;
const { [issuerName]: issuer } = await loadAccounts([issuerName]);
const { asset, id: tusdc } = await deployTestAsset(issuer, "TUSDC");
log(`TUSDC ${contractLink(tusdc)}`);
const { id: faucet } = await deploy(admin, hashes.testFaucet, {
  token: tusdc,
  amount: FAUCET_DRIP,
  cooldown: FAUCET_COOLDOWN,
});
log(`faucet ${contractLink(faucet)}`);

// The issuer can't hold its own asset, so the seed LP is a separate account.
const { appSeedLp: seed } = await loadAccounts(["appSeedLp"]);
await trust(seed, asset);
// Seed capital plus a little for the seed policy's premium.
await sacCall(issuer, tusdc, "mint", [addr(seed.publicKey()), i128(SEED_LP + units(1_000))]);
await sacCall(issuer, tusdc, "set_admin", [addr(faucet)]);
log("seed LP funded; faucet is now the only minter");

// Scripted feeds + price guard: real Reflector (15 min freshness) + two scripted feeds.
// The scripted feeds only move when someone replays a crash, so they get the
// longest freshness limit the guard allows (7 days) instead of going stale.
const feeds = [];
for (const name of ["A", "B"]) {
  const { id } = await deploy(admin, hashes.scenarioFeed, { admin: me, assets: [USDC_KEY] });
  feeds.push(id);
  log(`scripted feed ${name} ${contractLink(id)}`);
}
const feedClients = await Promise.all(feeds.map((id) => client("scenario_feed.wasm", id, admin)));
await setFeeds(feedClients, [1.0, 1.0]);

const { id: guard } = await deploy(admin, hashes.pegOracle, { admin: me, label: "USDC" });
const g = await client("peg_oracle.wasm", guard, admin);
await g.call("add_source", { oracle: REFLECTOR_TESTNET, asset: USDC_KEY, max_age: 900n });
for (const f of feeds) await g.call("add_source", { oracle: f, asset: USDC_KEY, max_age: 604_800n });
log(`price guard ${contractLink(guard)}`);

const { id: pool } = await deploy(admin, hashes.coverPool, { admin: me, asset: tusdc, oracle: guard, config: APP_CONFIG });
log(`pool ${contractLink(pool)}`);

const seedPool = await client("cover_pool.wasm", pool, seed);
const dep = await seedPool.call("deposit", { lp: seed.publicKey(), amount: SEED_LP });
log(`seed LP deposited 250,000  ${dep.hash}`);
const buy = await seedPool.call("buy", { buyer: seed.publicKey(), covered: units(40_000), duration: 30n * 86_400n });
log(`seed policy: 40,000 covered for 30 days  ${buy.hash}`);

const out = {
  network: "testnet",
  rpcUrl: NET.rpcUrl,
  networkPassphrase: NET.networkPassphrase,
  createdAt: new Date().toISOString(),
  admin: me,
  wasmHashes: hashes,
  markets: [
    {
      symbol: "USDC",
      name: "USD Coin",
      pool,
      guard,
      collateral: tusdc,
      collateralCode: "TUSDC",
      collateralIssuer: issuer.publicKey(),
      faucet,
      sources: [
        { id: REFLECTOR_TESTNET, name: "Reflector (CEX/DEX)", kind: "real" },
        { id: feeds[0], name: "Scripted feed A", kind: "scripted" },
        { id: feeds[1], name: "Scripted feed B", kind: "scripted" },
      ],
    },
  ],
  config: APP_CONFIG,
  seedTransactions: { deposit: dep.hash, buy: buy.hash },
};
writeFileSync(OUT, JSON.stringify(out, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2) + "\n");
log("wrote deployments/app.json");
