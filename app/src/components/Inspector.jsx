import { ago, at, now, span, tokens, usd } from "../format.js";
import { usePolling } from "../hooks.js";
import { poolEvents, send } from "../stellar.js";
import { Badge, ContractLink, Loading, PhaseBadge, Stat, TxLink } from "./ui.jsx";

const STATUS = {
  Fresh: ["ok", "Fresh: counted"],
  Stale: ["warn", "Stale: older than its limit, ignored"],
  Missing: ["warn", "No price for this coin, ignored"],
  Invalid: ["bad", "Zero, negative or future-dated, ignored"],
  Failed: ["bad", "Oracle call failed, ignored"],
};

const EVENT_TEXT = {
  watch_started: (d) => `Watch started: ${d.below} oracles below the trigger, median ${usd(d.price)}`,
  watch_observed: (d) => `Still below: observation ${d.observations}, median ${usd(d.price)}`,
  watch_reset: (d) => `Price recovered (${d.fresh} fresh, ${d.below} below): back to Normal`,
  observation_skipped: (d) => `Not enough fresh data (${d.fresh} fresh, ${d.below} below): no change`,
  triggered: (d) => `TRIGGERED after ${d.observations} observations: settle price ${usd(d.settle_price)}`,
  cover_bought: (d) => `Cover bought: policy #${d.policy_id}, ${tokens(d.covered, 0)} TUSDC`,
  policy_settled: (d) => `Policy #${d.policy_id} settled: ${d.status?.tag ?? d.status} ${tokens(d.amount)} TUSDC`,
  deposited: (d) => `LP deposited ${tokens(d.amount, 0)} TUSDC`,
  withdraw_requested: (d) => `LP requested withdrawal of ${tokens(d.shares, 0)} shares`,
  withdrawn: (d) => `LP withdrew ${tokens(d.amount)} TUSDC`,
};
const KEY_EVENTS = new Set(["watch_started", "watch_reset", "triggered", "policy_settled"]);

export default function Inspector({ market, state, wallet, run }) {
  const events = usePolling(() => poolEvents(market.pool), [market.pool, state.data?.pool.last_observe, state.data?.pool.next_policy_id], 30_000);

  if (!state.data) return <Loading />;
  const { config, pool, watch, trigger, guard, sources, readings } = state.data;
  const phase = pool.phase.tag;
  const t = now();
  const kindOf = (id) => market.sources.find((s) => s.id === id);
  const nextObserve = Number(pool.last_observe) + Number(config.observe_interval) - t;

  return (
    <>
      <section className="panel">
        <div className="panel-head">
          <h2>Price guard for {market.symbol}</h2>
          <ContractLink id={market.guard}>guard contract ↗</ContractLink>
        </div>
        <p className="muted">
          The pool never reads a single oracle. It asks this guard whether at least <b>{config.min_agree}</b> fresh sources put {market.symbol}{" "}
          below <b>{usd(config.strike, 2)}</b>. A source that is stale, missing, malformed or failing is skipped, not trusted, and too little
          fresh data never triggers anything.
        </p>
        <table className="table">
          <thead>
            <tr>
              <th>Source</th>
              <th>Price</th>
              <th>Updated</th>
              <th>Freshness limit</th>
              <th>Verdict</th>
            </tr>
          </thead>
          <tbody>
            {sources.map((s, i) => {
              const r = readings[i];
              const meta = kindOf(s.oracle);
              const [tone, text] = STATUS[r.status.tag] ?? ["neutral", r.status.tag];
              const below = r.status.tag === "Fresh" && r.price < config.strike;
              return (
                <tr key={s.oracle}>
                  <td>
                    <div>{meta?.name ?? "Oracle"}</div>
                    <div className="small">
                      <Badge tone={meta?.kind === "real" ? "ok" : "warn"}>{meta?.kind === "real" ? "real oracle" : "scripted for the demo"}</Badge>{" "}
                      <ContractLink id={s.oracle} />
                    </div>
                  </td>
                  <td className={below ? "price-below" : ""}>{r.price > 0n ? usd(r.price) : "–"}</td>
                  <td>{Number(r.timestamp) ? ago(r.timestamp) : "–"}</td>
                  <td>{span(Number(s.max_age))}</td>
                  <td>
                    <Badge tone={tone}>{text}</Badge>
                    {below && (
                      <div className="small price-below">
                        below {usd(config.strike, 2)}
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div className="stats verdict">
          <Stat label="Fresh sources" value={`${guard.fresh} of ${sources.length}`} />
          <Stat label="Below trigger" value={`${guard.below}`} hint={`needs ${config.min_agree}`} />
          <Stat label="Median of fresh" value={guard.fresh ? usd(guard.median) : "–"} />
          <Stat
            label="Guard says"
            value={guard.depegged ? "DEPEGGED" : guard.fresh < config.min_agree ? "Not enough data" : "Peg holds"}
            hint={guard.depegged ? `median of those below: ${usd(guard.median_below)}` : undefined}
          />
        </div>
      </section>

      <section className="panel">
        <div className="panel-head">
          <h2>Pool state</h2>
          <PhaseBadge phase={phase} />
        </div>
        {phase === "Normal" && (
          <p className="muted">
            Nothing is being watched. The first observation where the guard says “depegged” opens a watch window of {span(Number(config.trigger_window))}.
          </p>
        )}
        {watch && phase === "Watch" && (
          <WatchProgress watch={watch} config={config} t={t} />
        )}
        {trigger && (
          <div className="stats">
            <Stat label="Depeg began" value={at(trigger.watch_start)} />
            <Stat label="Triggered" value={at(trigger.at)} />
            <Stat label="Settle price" value={usd(trigger.settle_price)} hint="average over the watch window" />
          </div>
        )}
        <div className="keeper-row">
          <div className="muted small">
            Last observation {ago(pool.last_observe)}.{" "}
            {phase !== "Triggered" && (nextObserve > 0 ? `Next allowed in ${span(nextObserve)}.` : "An observation can run now.")} Anyone can call{" "}
            <code>observe()</code>; a keeper bot normally does.
          </div>
          {wallet && market.live && phase !== "Triggered" && (
            <button disabled={nextObserve > 0} onClick={() => run("Run a keeper step: observe()", () => send(market.pool, "observe", {}, wallet))}>
              Run a keeper step
            </button>
          )}
        </div>
      </section>

      <section className="panel">
        <div className="panel-head">
          <h2>Timeline</h2>
          <span className="muted small">pool events from the last 7 days (RPC retention)</span>
        </div>
        {!events.data ? (
          <Loading what="Reading pool events…" />
        ) : events.data.length === 0 ? (
          <p className="muted">No events in the RPC's retention window.</p>
        ) : (
          <ol className="timeline">
            {[...events.data].reverse().map((e, i) => (
              <li key={`${e.hash}-${i}`} className={KEY_EVENTS.has(e.name) ? `key ev-${e.name}` : ""}>
                <span className="tl-time">{e.at.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" })}</span>
                <span className="tl-text">{EVENT_TEXT[e.name]?.(e.data) ?? e.name}</span>
                <TxLink hash={e.hash}>tx ↗</TxLink>
              </li>
            ))}
          </ol>
        )}
      </section>
    </>
  );
}

function WatchProgress({ watch, config, t }) {
  const elapsed = t - Number(watch.start);
  const window = Number(config.trigger_window);
  const obs = Number(watch.observations);
  const avg = obs ? Number(watch.price_sum) / obs : 0;
  return (
    <>
      <div className="stats">
        <Stat label="Watching since" value={at(watch.start)} />
        <Stat label="Time" value={`${span(Math.min(elapsed, window))} of ${span(window)}`} />
        <Stat label="Observations" value={`${obs} of at least ${config.min_observations}`} />
        <Stat label="Average so far" value={usd(avg)} hint="becomes the settle price" />
      </div>
      <div className="progress" aria-label="Watch window progress">
        <div style={{ width: `${Math.min(100, (elapsed / window) * 100)}%` }} />
      </div>
      <p className="muted small">
        It triggers once the window has passed and enough observations agree. One observation with the price back above the trigger (and enough
        fresh sources) resets it.
      </p>
    </>
  );
}
