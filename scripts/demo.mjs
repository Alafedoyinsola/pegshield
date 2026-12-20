// PegShield one-command demo (testnet, about 8 minutes).
//
//   npm install && npm run demo
//
// Deploys a fresh set of contracts from ./wasm and plays the whole story with
// real transactions, printing an explorer link for each:
//   1. accounts, test collateral (TUSDC), two SCRIPTED feeds, the price guard
//      (real Reflector testnet USDC feed + the two scripted feeds), the pool
//   2. an LP deposits; a buyer buys cover
//   3. ACT 1 — one feed alone crashes: the guard refuses to call it a depeg
//   4. a second policy is bought just before the crash (it won't have started)
//   5. ACT 2 — both scripted feeds follow a depeg path: Watch → Triggered
//   6. the keeper settles everything: policy 1 Paid, policy 2 Refunded
//   7. the LP withdraws what is left
// Then writes deployments/demo-latest.json for the keeper, replay and app.
//
// Needs only Node 22.12+. The scripted feeds are labelled as such on-chain;
// see README "What's real and what's scripted".
import {
  NET,
  addr,
  client,
  contractLink,
  deploy,
  deployTestAsset,
  fmt,
  i128,
  loadAccounts,
  log,
  sacBalance,
  sacCall,
  sleep,
  trust,
  txLink,
  units,
  uploadWasm,
} from "./lib/stellar.mjs";
import { saveDeployment } from "./lib/deployment.mjs";
import { CRASH_PATH, USDC_KEY, feedPrice, setFeeds } from "./replay.mjs";
import { observe, settleAll } from "./keeper.mjs";

/** Real Reflector testnet "external CEX/DEX" feed (USDC, USDT, EURC...). */
const REFLECTOR_TESTNET = "CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63";

/** Demo timings: minutes instead of hours. Production values are in the README. */
export const DEMO_CONFIG = {
  strike: 970_000n, // $0.97 in micro-USD
  min_agree: 2,
  observe_interval: 30n,
  trigger_window: 120n,
  min_observations: 3,
  activation_delay: 60n,
  min_duration: 300n,
  max_duration: 90n * 86_400n,
  min_cover: units(1),
  max_loss_bps: 3_000,
  base_apr_bps: 200,
  kink_util_bps: 8_000,
  kink_apr_bps: 1_500,
  max_apr_bps: 5_000,
  lp_cooldown: 60n,
};

const proof = []; // [step, link] for the summary
const step = (label, hash) => {
  if (hash) {
    proof.push([label, txLink(hash)]);
    log(`  ✓ ${label}  ${txLink(hash)}`);
  } else log(`  ✓ ${label}`);
};
const head = (t) => console.log(`\n━━ ${t} ${"━".repeat(Math.max(0, 70 - t.length))}`);

async function waitUntil(pool, unixSecs, why) {
  const ms = Number(unixSecs) * 1000 - Date.now() + 3000;
  if (ms > 0) {
    log(`  … waiting ${Math.ceil(ms / 1000)} s (${why})`);
    await sleep(ms);
  }
}

async function observeLogged(pool, guard, label) {
  const g = await guard.view("check", { strike: DEMO_CONFIG.strike, min_agree: DEMO_CONFIG.min_agree });
  let o = await observe(pool);
  while (o.skipped) {
    await sleep(5_000);
    o = await observe(pool);
  }
  log(
    `  ${label}: guard sees ${g.below}/${g.fresh} fresh oracles below $0.97` +
      (g.below ? ` (median of those $${(Number(g.median_below) / 1e6).toFixed(4)})` : "") +
      ` → pool ${o.phase}`,
  );
  proof.push([`${label}: ${o.phase}`, txLink(o.hash)]);
  return o.phase;
}

// ---------------------------------------------------------------------------

head("1. Setup");
const acc = await loadAccounts(["admin", "lp", "buyer", "keeper"]);
for (const [name, kp] of Object.entries(acc)) log(`  ${name.padEnd(6)} ${kp.publicKey()}`);

const hashes = {
  scenarioFeed: await uploadWasm(acc.admin, "scenario_feed.wasm"),
  pegOracle: await uploadWasm(acc.admin, "peg_oracle.wasm"),
  coverPool: await uploadWasm(acc.admin, "cover_pool.wasm"),
};
step("wasm uploaded (or already on-chain)");

const { asset: tusdc, id: tusdcId } = await deployTestAsset(acc.admin, "TUSDC");
for (const who of ["lp", "buyer"]) await trust(acc[who], tusdc);
step(`test collateral TUSDC  ${contractLink(tusdcId)}`);
const mint1 = await sacCall(acc.admin, tusdcId, "mint", [addr(acc.lp.publicKey()), i128(units(100_000))]);
step("minted 100,000 TUSDC to the LP", mint1.hash);
const mint2 = await sacCall(acc.admin, tusdcId, "mint", [addr(acc.buyer.publicKey()), i128(units(1_000))]);
step("minted 1,000 TUSDC to the buyer", mint2.hash);

const admin = acc.admin.publicKey();
const feedIds = [];
for (const name of ["A", "B"]) {
  const { id } = await deploy(acc.admin, hashes.scenarioFeed, { admin, assets: [USDC_KEY] });
  feedIds.push(id);
  step(`scripted feed ${name}  ${contractLink(id)}`);
}
const feeds = await Promise.all(feedIds.map((id) => client("scenario_feed.wasm", id, acc.admin)));
await setFeeds(feeds, [1.0, 1.0]);
step("scripted feeds set to $1.00");

const { id: guardId } = await deploy(acc.admin, hashes.pegOracle, { admin, label: "USDC" });
const guardAdmin = await client("peg_oracle.wasm", guardId, acc.admin);
for (const [oracle, name] of [[REFLECTOR_TESTNET, "Reflector (real)"], [feedIds[0], "feed A"], [feedIds[1], "feed B"]]) {
  await guardAdmin.call("add_source", { oracle, asset: USDC_KEY, max_age: 900n });
  log(`    source added: ${name}`);
}
step(`price guard (2 of 3)  ${contractLink(guardId)}`);

const { id: poolId } = await deploy(acc.admin, hashes.coverPool, {
  admin,
  asset: tusdcId,
  oracle: guardId,
  config: DEMO_CONFIG,
});
step(`cover pool  ${contractLink(poolId)}`);

const deployment = {
  network: "testnet",
  rpcUrl: NET.rpcUrl,
  createdAt: new Date().toISOString(),
  accounts: Object.fromEntries(Object.entries(acc).map(([k, v]) => [k, v.publicKey()])),
  wasmHashes: hashes,
  contracts: { tusdc: tusdcId, feedA: feedIds[0], feedB: feedIds[1], reflector: REFLECTOR_TESTNET, guard: guardId, pool: poolId },
  config: DEMO_CONFIG,
  proof,
};
saveDeployment(deployment);

const lpPool = await client("cover_pool.wasm", poolId, acc.lp);
const buyerPool = await client("cover_pool.wasm", poolId, acc.buyer);
const keeperPool = await client("cover_pool.wasm", poolId, acc.keeper);
const guard = guardAdmin;

head("2. An LP underwrites, a buyer buys cover");
const dep = await lpPool.call("deposit", { lp: acc.lp.publicKey(), amount: units(100_000) });
step(`LP deposited 100,000 TUSDC → ${fmt(dep.result)} shares`, dep.hash);
const q = await buyerPool.view("quote", { covered: units(20_000), duration: 7n * 86_400n });
log(`  quote: 20,000 for 7 days → premium ${fmt(q.premium)} (APR ${q.apr_bps / 100}%, utilization ${q.utilization_bps / 100}%)`);
const buy1 = await buyerPool.call("buy", { buyer: acc.buyer.publicKey(), covered: units(20_000), duration: 7n * 86_400n });
const pol1 = await buyerPool.view("policy", { policy_id: buy1.result });
step(`policy #${buy1.result}: 20,000 TUSDC covered, premium ${fmt(pol1.premium)}`, buy1.hash);
await observeLogged(keeperPool, guard, "observe (all calm)");
await waitUntil(keeperPool, pol1.start, "cover activation delay");

head("3. ACT 1: one feed alone crashes to $0.80");
await setFeeds(feeds, [0.8, 1.0]);
log("  feed A → $0.80, feed B $1.00, Reflector unchanged");
await sleep(Number(DEMO_CONFIG.observe_interval) * 1000);
const act1 = await observeLogged(keeperPool, guard, "observe (one rogue feed)");
if (act1 !== "Normal") throw new Error("guard should have ignored a single rogue feed");
log("  → one oracle can't trigger a payout.");
await setFeeds(feeds, [1.0, 1.0]);

head("4. A second policy, bought just before the crash");
const buy2 = await buyerPool.call("buy", { buyer: acc.buyer.publicKey(), covered: units(5_000), duration: 7n * 86_400n });
step(`policy #${buy2.result}: 5,000 TUSDC covered, starts in ${DEMO_CONFIG.activation_delay}s`, buy2.hash);

head("5. ACT 2: USDC depegs (both scripted feeds follow the path)");
await sleep(Number(DEMO_CONFIG.observe_interval) * 1000);
let phase = "Normal";
for (let i = 0; phase !== "Triggered"; i++) {
  if (i >= 12) throw new Error("pool did not trigger");
  const [a, b] = CRASH_PATH[Math.min(i, CRASH_PATH.length - 1)];
  await setFeeds(feeds, [a, b]);
  phase = await observeLogged(keeperPool, guard, `observe #${i + 1} (A $${a}, B $${b})`);
  if (phase !== "Triggered") await sleep(Number(DEMO_CONFIG.observe_interval) * 1000);
}
const trig = await keeperPool.view("trigger");
log(`  TRIGGERED: depeg began ${new Date(Number(trig.watch_start) * 1000).toISOString().slice(11, 19)} UTC, settle price $${(Number(trig.settle_price) / 1e6).toFixed(4)}`);

head("6. The keeper settles every policy");
const before = await sacBalance(tusdcId, acc.buyer.publicKey());
const s = await settleAll(keeperPool);
s.hashes.forEach((h) => step(`settle_many(${s.candidates.join(", ")}) by the keeper`, h));
const after = await sacBalance(tusdcId, acc.buyer.publicKey());
const p1 = await keeperPool.view("policy", { policy_id: buy1.result });
const p2 = await keeperPool.view("policy", { policy_id: buy2.result });
log(`  policy #${buy1.result}: ${p1.status.tag} ${fmt(p1.paid)} TUSDC`);
log(`  policy #${buy2.result}: ${p2.status.tag} ${fmt(p2.paid)} TUSDC (premium back: cover hadn't started)`);
log(`  buyer received ${fmt(after - before)} TUSDC`);

head("7. The LP exits");
const pos = await lpPool.view("position", { lp: acc.lp.publicKey() });
const req = await lpPool.call("request_withdraw", { lp: acc.lp.publicKey(), shares: pos.shares });
step(`LP requested withdrawal of all shares (value ${fmt(pos.value)})`, req.hash);
const reqPos = await lpPool.view("position", { lp: acc.lp.publicKey() });
await waitUntil(lpPool, reqPos.ready_at, "LP cooldown");
const wd = await lpPool.call("withdraw", { lp: acc.lp.publicKey() });
step(`LP withdrew ${fmt(wd.result)} TUSDC`, wd.hash);
const end = await lpPool.view("pool");
log(`  pool now: capital ${fmt(end.capital)}, locked ${fmt(end.locked)}, phase ${end.phase.tag}`);
await setFeeds(feeds, [1.0, 1.0]);

deployment.result = {
  policy1: { status: p1.status.tag, paid: p1.paid },
  policy2: { status: p2.status.tag, paid: p2.paid },
  settlePrice: trig.settle_price,
  lpWithdrew: wd.result,
};
saveDeployment(deployment);

head("Done: every step above is a real testnet transaction");
for (const [label, link] of proof) console.log(`  ${label.padEnd(52).slice(0, 52)} ${link}`);
console.log(`\n  Contracts and links saved to deployments/demo-latest.json`);
console.log(`  Pool: ${contractLink(poolId)}`);
