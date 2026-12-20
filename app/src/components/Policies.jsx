import { at, now, span, tokens } from "../format.js";
import { usePolling } from "../hooks.js";
import { send, view } from "../stellar.js";
import { Badge, Loading, Notice } from "./ui.jsx";

const STATUS_TONE = { Active: "ok", Paid: "good", Refunded: "warn", Expired: "neutral" };
const MAX_SCAN = 300;

/** Can `settle` act on this policy now? (mirrors the pool's settle rules) */
function settleable(p, phase, watch, t) {
  if (p.status.tag !== "Active") return false;
  if (phase === "Triggered") return true;
  if (phase === "Watch") return t >= Number(p.end) && Number(p.end) <= Number(watch?.start ?? 0);
  return t >= Number(p.end);
}

export default function Policies({ market, state, wallet, run }) {
  const mineOnly = market.live;
  const q = usePolling(
    async () => {
      if (!state.data) return null;
      const last = Number(state.data.pool.next_policy_id) - 1;
      const ids = [];
      for (let id = last; id >= 1 && ids.length < MAX_SCAN; id--) ids.push(BigInt(id));
      const all = await Promise.all(ids.map((id) => view(market.pool, "policy", { policy_id: id }).then((p) => ({ id, ...p }))));
      return mineOnly ? all.filter((p) => p.owner === wallet?.address) : all;
    },
    [market.pool, wallet?.address, state.data?.pool.next_policy_id, state.data?.pool.phase.tag, state.data?.pool.locked],
    20_000,
  );

  if (mineOnly && !wallet) return <Notice>Connect a wallet to see your policies.</Notice>;
  if (!state.data || !q.data) return <Loading />;
  const { pool, watch, trigger } = state.data;
  const phase = pool.phase.tag;
  const t = now();

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>{mineOnly ? "My policies" : "Policies in this demo pool"}</h2>
        <span className="muted">{q.data.length} found</span>
      </div>
      {phase === "Triggered" && trigger && (
        <Notice tone="good">
          The pool triggered at an average depeg price of ${(Number(trigger.settle_price) / 1e6).toFixed(4)}. Cover that was active when the depeg
          began on {at(trigger.watch_start)} is paid out; cover that hadn't started yet gets its premium back.
        </Notice>
      )}
      {q.data.length === 0 ? (
        <p className="muted">No policies yet. Buy cover to see it here.</p>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>#</th>
              <th>Covered</th>
              <th>Premium</th>
              <th>Active</th>
              <th>Status</th>
              <th>Paid to owner</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {q.data.map((p) => {
              const started = t >= Number(p.start);
              return (
                <tr key={String(p.id)}>
                  <td>{String(p.id)}</td>
                  <td>{tokens(p.covered, 0)}</td>
                  <td>{tokens(p.premium)}</td>
                  <td className="small">
                    {at(p.start)} → {at(p.end)}
                    {p.status.tag === "Active" && !started && <div className="muted">starts in {span(Number(p.start) - t)}</div>}
                  </td>
                  <td>
                    <Badge tone={STATUS_TONE[p.status.tag]}>{p.status.tag}</Badge>
                  </td>
                  <td>{p.paid > 0n ? `${tokens(p.paid)} TUSDC` : "–"}</td>
                  <td>
                    {wallet && market.live && settleable(p, phase, watch, t) && (
                      <button
                        className="small-btn"
                        onClick={async () => {
                          await run(`Settle policy #${p.id}`, () => send(market.pool, "settle", { policy_id: p.id }, wallet));
                          q.reload();
                        }}
                      >
                        {phase === "Triggered" ? "Claim" : "Close"}
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <p className="muted small">
        Anyone can settle any policy, so a keeper normally does it for you. The money always goes to the policy owner.
      </p>
    </section>
  );
}
