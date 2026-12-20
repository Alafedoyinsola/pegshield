// Crash replay: pushes scripted prices into the two SCRIPTED testnet feeds.
//
//   npm run replay -- rogue     one feed alone crashes (the guard must NOT trigger)
//   npm run replay -- crash     both scripted feeds follow a depeg path, one step
//   npm run replay -- reset     both back to $1.00
//   add --app to drive the web app's feeds (deployments/app.json) instead,
//   and --market USDT to pick one of its markets (default: the first).
//   Careful: a pool that triggers stays triggered, so on the app's pool reset
//   before the watch window ends unless you mean to end it.
//
// The depeg path has the shape of a real one (drift, break below $0.97, hold)
// with the two feeds slightly apart, like two independent venues.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT, client, loadAccounts, log, txLink } from "./lib/stellar.mjs";
import { loadDeployment } from "./lib/deployment.mjs";

/** SEP-40 asset key for a symbol, the way Reflector names them: Other("USDC"). */
export const assetKey = (symbol) => ({ tag: "Other", values: [symbol] });
export const USDC_KEY = assetKey("USDC");

/** Dollars → feed units (14 decimals, like Reflector). */
export const feedPrice = (usd) => BigInt(Math.round(usd * 1e6)) * 10n ** 8n;

/** Depeg path, one [feed A, feed B] pair per observation. */
export const CRASH_PATH = [
  [0.958, 0.962],
  [0.941, 0.947],
  [0.932, 0.936],
  [0.925, 0.928],
  [0.921, 0.926],
  [0.918, 0.923],
  [0.917, 0.92],
];

export async function setFeeds(feeds, [a, b], asset = USDC_KEY) {
  const out = [];
  for (const [feed, usd] of [[feeds[0], a], [feeds[1], b]]) {
    const { hash } = await feed.call("set_price", { asset, price: feedPrice(usd) });
    out.push(hash);
  }
  return out;
}

// ---- CLI ----
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const forApp = args.includes("--app"); // drive the web app's long-lived feeds instead of the last demo's
  const mi = args.indexOf("--market");
  const symbol = mi >= 0 ? args[mi + 1] : null;
  const [mode = "crash", stepArg = "0"] = args.filter((a, i) => !a.startsWith("--") && !(mi >= 0 && i === mi + 1));
  const step = Number(stepArg);
  let admin, feedIds, asset = USDC_KEY;
  if (forApp) {
    const app = JSON.parse(readFileSync(join(ROOT, "deployments", "app.json"), "utf8"));
    const market = symbol ? app.markets.find((m) => m.symbol === symbol) : app.markets[0];
    if (!market) throw new Error(`No market ${symbol} in deployments/app.json`);
    ({ appAdmin: admin } = await loadAccounts(["appAdmin"]));
    feedIds = market.sources.filter((s) => s.kind === "scripted").map((s) => s.id);
    asset = assetKey(market.symbol);
    log(`${market.symbol} market, pool ${market.pool}`);
  } else {
    const d = loadDeployment();
    ({ admin } = await loadAccounts(["admin"]));
    feedIds = [d.contracts.feedA, d.contracts.feedB];
  }
  const feeds = await Promise.all(feedIds.map((id) => client("scenario_feed.wasm", id, admin)));
  const prices =
    mode === "rogue" ? [0.8, 1.0] : mode === "reset" ? [1.0, 1.0] : CRASH_PATH[Math.min(step, CRASH_PATH.length - 1)];
  const hashes = await setFeeds(feeds, prices, asset);
  log(`feeds → A $${prices[0]}, B $${prices[1]}`);
  hashes.forEach((h) => log(`  ${txLink(h)}`));
}
