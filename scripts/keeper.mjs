// Keeper: calls `observe()` every interval, and settles policies whenever it can:
// all of them after a trigger, ended ones otherwise (which frees LP capital).
// Anyone can run it. It holds no special rights, and payouts always go to policy owners.
//
//   npm run keeper                 watch the latest demo pool
//   npm run keeper -- <POOL_ID>    watch another pool
//   npm run keeper -- --once       one round, then exit
import { pathToFileURL } from "node:url";
import { client, loadAccounts, log, sleep, txLink } from "./lib/stellar.mjs";
import { loadDeployment } from "./lib/deployment.mjs";

const BATCH = 25; // the pool's MAX_BATCH

export const errorCode = (e) => Number(/Error\(Contract, #(\d+)\)/.exec(String(e?.message ?? e))?.[1] ?? 0);

/** One `observe()` call. Returns `{ phase, hash }`, or `{ skipped }` if called too soon. */
export async function observe(pool) {
  try {
    const { result, hash } = await pool.call("observe");
    return { phase: result.tag, hash };
  } catch (e) {
    if (errorCode(e) === 6) return { skipped: "TooSoon" };
    throw e;
  }
}

/** Settle every policy that can be settled now. Returns `{ settled, hashes }`. */
export async function settleAll(pool) {
  const p = await pool.view("pool");
  const now = BigInt(Math.floor(Date.now() / 1000));
  const triggered = p.phase.tag === "Triggered";
  const ready = [];
  for (let id = 1n; id < p.next_policy_id; id++) {
    const pol = await pool.view("policy", { policy_id: id });
    if (pol.status.tag !== "Active") continue;
    if (triggered || pol.end <= now) ready.push(id);
  }
  const hashes = [];
  let settled = 0;
  for (let i = 0; i < ready.length; i += BATCH) {
    const { result, hash } = await pool.call("settle_many", { policy_ids: ready.slice(i, i + BATCH) });
    settled += result;
    hashes.push(hash);
  }
  return { settled, hashes, candidates: ready };
}

export async function runKeeper({ poolId, once = false }) {
  const { keeper } = await loadAccounts(["keeper"]);
  const pool = await client("cover_pool.wasm", poolId, keeper);
  const cfg = await pool.view("config");
  log(`keeper ${keeper.publicKey()} watching pool ${poolId} every ${cfg.observe_interval}s`);
  for (;;) {
    const o = await observe(pool);
    if (o.skipped) log(`observe skipped (${o.skipped})`);
    else log(`observe → ${o.phase}  ${o.hash ? txLink(o.hash) : "(no change, nothing sent)"}`);
    const s = await settleAll(pool);
    if (s.settled) log(`settled ${s.settled} policies  ${s.hashes.map(txLink).join(" ")}`);
    if (once) return;
    await sleep(Number(cfg.observe_interval) * 1000 + 2000);
  }
}

// ---- CLI ----
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const poolId = args.find((a) => a.startsWith("C")) ?? loadDeployment().contracts.pool;
  await runKeeper({ poolId, once: args.includes("--once") });
}
