// Upgrades the app's long-lived pools (deployments/app.json) to wasm/cover_pool.wasm
// in place, through the pool's admin-only `upgrade`. State (capital, shares,
// policies) is kept. Records the new wasm hash in deployments/app.json.
//
//   npm run upgrade:app
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, client, loadAccounts, log, txLink, uploadWasm } from "./lib/stellar.mjs";

const file = join(ROOT, "deployments", "app.json");
const app = JSON.parse(readFileSync(file, "utf8"));
const { appAdmin: admin } = await loadAccounts(["appAdmin"]);

const hash = await uploadWasm(admin, "cover_pool.wasm");
log(`cover_pool wasm ${hash}`);
for (const m of app.markets) {
  const pool = await client("cover_pool.wasm", m.pool, admin);
  const before = await pool.view("pool");
  const { hash: tx } = await pool.call("upgrade", { wasm_hash: Buffer.from(hash, "hex") });
  const after = await pool.view("pool");
  const same = JSON.stringify(before, (_, v) => (typeof v === "bigint" ? v.toString() : v)) ===
    JSON.stringify(after, (_, v) => (typeof v === "bigint" ? v.toString() : v));
  log(`${m.symbol} pool ${m.pool} upgraded  ${txLink(tx)}  state kept: ${same}`);
  (app.upgrades ??= []).push({ market: m.symbol, pool: m.pool, wasmHash: hash, tx, at: new Date().toISOString() });
}
app.wasmHashes.coverPool = hash;
writeFileSync(file, JSON.stringify(app, null, 2) + "\n");
log("updated deployments/app.json");
