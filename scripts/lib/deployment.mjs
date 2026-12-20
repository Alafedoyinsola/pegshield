// The latest demo deployment, written by `npm run demo` and read by the
// keeper, the replay and the app.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./stellar.mjs";

export const LATEST = join(ROOT, "deployments", "demo-latest.json");

export function loadDeployment() {
  if (!existsSync(LATEST)) {
    throw new Error("No demo deployment yet. Run `npm run demo` first.");
  }
  return JSON.parse(readFileSync(LATEST, "utf8"));
}

export function saveDeployment(d) {
  writeFileSync(LATEST, JSON.stringify(d, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2) + "\n");
}
