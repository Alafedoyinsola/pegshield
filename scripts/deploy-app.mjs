// Deploys the long-lived testnet contracts the web app points at, and writes
// deployments/app.json (which the app imports).
//
//   npm run deploy:app                          refuses if deployments/app.json already exists
//   npm run deploy:app -- --force               deploy a new set anyway (USDC market)
//   npm run deploy:app -- --add-market USDT     add a market to the existing set
//
// Unlike `npm run demo` (fresh contracts, fast timings, one story), this set
// stays up: seeded pools, a faucet that is the only minter of the test
// collateral, and timings a person can follow by clicking (minutes, not hours).
//
// Every market pays out in the same collateral (TUSDC). A USDT market covers
// USDT holders against a USDT depeg and pays them in TUSDC: cover should pay in
// something other than the coin that broke.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Asset } from "@stellar/stellar-sdk";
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
import { assetKey, setFeeds } from "./replay.mjs";

const OUT = join(ROOT, "deployments", "app.json");
const REFLECTOR_TESTNET = "CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63";
const NAMES = { USDC: "USD Coin", USDT: "Tether USD", DAI: "Dai", EURC: "Euro Coin" };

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
// An added market is seeded from faucet drips (the faucet is the only minter).
const ADDED_DRIPS = 5;

const json = (v) => JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x), 2) + "\n";

/**
 * Two scripted feeds + Reflector behind a price guard, then a cover pool on it.
 * The scripted feeds only move when someone replays a crash, so they get the
 * longest freshness limit the guard allows (7 days) instead of going stale.
 */
async function deployMarket({ admin, hashes, symbol, collateral }) {
  const me = admin.publicKey();
  const key = assetKey(symbol);
  const feeds = [];
  for (const name of ["A", "B"]) {
    const { id } = await deploy(admin, hashes.scenarioFeed, { admin: me, assets: [key] });
    feeds.push(id);
    log(`${symbol} scripted feed ${name} ${contractLink(id)}`);
  }
  const feedClients = await Promise.all(feeds.map((id) => client("scenario_feed.wasm", id, admin)));
  await setFeeds(feedClients, [1.0, 1.0], key);

  const { id: guard } = await deploy(admin, hashes.pegOracle, { admin: me, label: symbol });
  const g = await client("peg_oracle.wasm", guard, admin);
  await g.call("add_source", { oracle: REFLECTOR_TESTNET, asset: key, max_age: 900n });
  for (const f of feeds) await g.call("add_source", { oracle: f, asset: key, max_age: 604_800n });
  log(`${symbol} price guard ${contractLink(guard)}`);

  const { id: pool } = await deploy(admin, hashes.coverPool, { admin: me, asset: collateral, oracle: guard, config: APP_CONFIG });
  log(`${symbol} pool ${contractLink(pool)}`);
  return {
    symbol,
    name: NAMES[symbol] ?? symbol,
    pool,
    guard,
    sources: [
      { id: REFLECTOR_TESTNET, name: "Reflector (CEX/DEX)", kind: "real" },
      { id: feeds[0], name: "Scripted feed A", kind: "scripted" },
      { id: feeds[1], name: "Scripted feed B", kind: "scripted" },
    ],
  };
}

async function seedMarket(seed, pool, deposit, cover) {
  const p = await client("cover_pool.wasm", pool, seed);
  const dep = await p.call("deposit", { lp: seed.publicKey(), amount: deposit });
  log(`seed LP deposited ${Number(deposit / units(1)).toLocaleString("en-US")}  ${dep.hash}`);
  const buy = await p.call("buy", { buyer: seed.publicKey(), covered: cover, duration: 30n * 86_400n });
  log(`seed policy: ${Number(cover / units(1)).toLocaleString("en-US")} covered for 30 days  ${buy.hash}`);
  return { deposit: dep.hash, buy: buy.hash };
}

async function uploadAll(admin) {
  return {
    scenarioFeed: await uploadWasm(admin, "scenario_feed.wasm"),
    pegOracle: await uploadWasm(admin, "peg_oracle.wasm"),
    coverPool: await uploadWasm(admin, "cover_pool.wasm"),
    testFaucet: await uploadWasm(admin, "test_faucet.wasm"),
  };
}

const argv = process.argv.slice(2);
const addIdx = argv.indexOf("--add-market");
const { appAdmin: admin } = await loadAccounts(["appAdmin"]);
log(`admin ${admin.publicKey()}`);

if (addIdx >= 0) {
  // ---- add a market to the existing set ----
  const symbol = (argv[addIdx + 1] ?? "").toUpperCase();
  if (!symbol) throw new Error("Usage: npm run deploy:app -- --add-market USDT");
  const app = JSON.parse(readFileSync(OUT, "utf8"));
  if (app.markets.some((m) => m.symbol === symbol)) throw new Error(`${symbol} market already exists`);
  const base = app.markets[0];
  const hashes = await uploadAll(admin);
  const market = await deployMarket({ admin, hashes, symbol, collateral: base.collateral });

  // Seed capital: helper accounts each take one faucet drip and pass it to the seed LP.
  const asset = new Asset(base.collateralCode, base.collateralIssuer);
  const names = Array.from({ length: ADDED_DRIPS }, (_, i) => `appFunder${symbol}${i}`);
  const helpers = await loadAccounts(["appSeedLp", ...names]);
  const seed = helpers.appSeedLp;
  for (const n of names) {
    const h = helpers[n];
    await trust(h, asset);
    await (await client("test_faucet.wasm", base.faucet, h)).call("drip", { to: h.publicKey() });
    await sacCall(h, base.collateral, "transfer", [addr(h.publicKey()), addr(seed.publicKey()), i128(FAUCET_DRIP)]);
  }
  log(`seed LP received ${ADDED_DRIPS} × 10,000 TUSDC from the faucet`);
  const seedTx = await seedMarket(seed, market.pool, FAUCET_DRIP * BigInt(ADDED_DRIPS), units(10_000));

  app.markets.push({
    ...market,
    collateral: base.collateral,
    collateralCode: base.collateralCode,
    collateralIssuer: base.collateralIssuer,
    faucet: base.faucet,
    seedTransactions: seedTx,
    createdAt: new Date().toISOString(),
  });
  app.wasmHashes = hashes;
  writeFileSync(OUT, json(app));
  log(`added the ${symbol} market to deployments/app.json`);
} else {
  // ---- a whole new set: collateral, faucet, USDC market ----
  if (existsSync(OUT) && !argv.includes("--force")) {
    console.error("deployments/app.json exists. Use --force to deploy a new set, or --add-market SYMBOL.");
    process.exit(1);
  }
  const hashes = await uploadAll(admin);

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
  // Seed capital plus a little for the seed policies' premiums.
  await sacCall(issuer, tusdc, "mint", [addr(seed.publicKey()), i128(SEED_LP + units(1_000))]);
  await sacCall(issuer, tusdc, "set_admin", [addr(faucet)]);
  log("seed LP funded; faucet is now the only minter");

  const market = await deployMarket({ admin, hashes, symbol: "USDC", collateral: tusdc });
  const seedTransactions = await seedMarket(seed, market.pool, SEED_LP, units(40_000));

  const out = {
    network: "testnet",
    rpcUrl: NET.rpcUrl,
    networkPassphrase: NET.networkPassphrase,
    createdAt: new Date().toISOString(),
    admin: admin.publicKey(),
    wasmHashes: hashes,
    markets: [
      {
        ...market,
        collateral: tusdc,
        collateralCode: "TUSDC",
        collateralIssuer: issuer.publicKey(),
        faucet,
      },
    ],
    config: APP_CONFIG,
    seedTransactions,
  };
  writeFileSync(OUT, json(out));
  log("wrote deployments/app.json");
}
