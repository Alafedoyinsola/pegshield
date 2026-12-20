// Display helpers. Token amounts have 7 decimals; prices are micro-USD; rates are bps.
export const UNIT = 10_000_000n;
export const BPS = 10_000;

/** "1,250.5" → 12505000000n; null if not a number. */
export const toUnits = (text) => {
  const [whole, frac = ""] = String(text).trim().replace(/,/g, "").split(".");
  if (!/^\d*$/.test(whole) || !/^\d*$/.test(frac) || (whole === "" && frac === "")) return null;
  return BigInt(whole || "0") * UNIT + BigInt((frac + "0000000").slice(0, 7));
};

export const tokens = (v, digits = 2) =>
  (Number(v ?? 0) / 1e7).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });

export const usd = (micro, digits = 4) => `$${(Number(micro) / 1e6).toFixed(digits)}`;
export const pct = (bps, digits = 2) => `${(Number(bps) / 100).toFixed(digits)}%`;

export const now = () => Math.floor(Date.now() / 1000);

export function span(seconds) {
  const s = Math.max(0, Math.round(Number(seconds)));
  if (s < 90) return `${s}s`;
  if (s < 5400) return `${Math.round(s / 60)} min`;
  if (s < 2 * 86400) return `${(s / 3600).toFixed(1).replace(/\.0$/, "")} h`;
  return `${Math.round(s / 86400)} days`;
}

export const ago = (ts) => (Number(ts) ? `${span(now() - Number(ts))} ago` : "never");
export const at = (ts) =>
  new Date(Number(ts) * 1000).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

export const short = (id) => (id ? `${id.slice(0, 4)}…${id.slice(-4)}` : "");

/** The pool's premium curve (same integer maths as `apr_for` in the contract). */
export function aprFor(cfg, utilBps) {
  const u = BigInt(Math.min(utilBps, BPS));
  const [base, kinkU, kink, max] = [cfg.base_apr_bps, cfg.kink_util_bps, cfg.kink_apr_bps, cfg.max_apr_bps].map(BigInt);
  const apr = u <= kinkU ? base + ((kink - base) * u) / kinkU : kink + ((max - kink) * (u - kinkU)) / (BigInt(BPS) - kinkU);
  return Number(apr);
}

export const utilization = (pool) => (pool.capital > 0n ? Number((pool.locked * BigInt(BPS)) / pool.capital) : 0);
