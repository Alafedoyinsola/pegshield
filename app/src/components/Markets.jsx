import { MAINNET, MARKETS } from "../config.js";
import { ago, aprFor, pct, tokens, usd, utilization } from "../format.js";
import { usePolling } from "../hooks.js";
import { mainnetPrice, view } from "../stellar.js";
import { Badge, ContractLink, Loading, PhaseBadge, Stat, TxLink } from "./ui.jsx";

export default function Markets({ setTab, onPick }) {
  return (
    <>
      <section className="hero">
        <h1>Insurance against a stablecoin losing its dollar peg.</h1>
        <p>
          Buyers pay a small premium. Liquidity providers earn it. If at least two independent price oracles see the coin
          below <strong>$0.97</strong> for the whole watch window, every active policy pays out automatically. There is no claim form
          and no committee.
        </p>
        <div className="steps">
          <div>
            <b>1</b> Buy cover for an amount and a number of days
          </div>
          <div>
            <b>2</b> Keepers ask the price guard every minute
          </div>
          <div>
            <b>3</b> A depeg that lasts triggers the pool
          </div>
          <div>
            <b>4</b> Anyone can settle: payouts go only to policy owners
          </div>
        </div>
      </section>

      <MainnetPeg />

      <h2>Cover pools</h2>
      <div className="cards">
        {MARKETS.map((m, i) => (
          <MarketCard key={m.pool} market={m} onOpen={(t) => (onPick(i), setTab(t))} />
        ))}
      </div>
    </>
  );
}

function MainnetPeg() {
  const q = usePolling(
    () => Promise.all(MAINNET.usdc.map((s) => mainnetPrice(s).catch(() => null))),
    [],
    60_000,
  );
  return (
    <section className="panel mainnet">
      <div className="panel-head">
        <h2>USDC on Stellar mainnet, right now</h2>
        <Badge tone="ok">live, read-only</Badge>
      </div>
      <p className="muted">
        These are the production oracles a mainnet PegShield would read, queried from your browser through{" "}
        <code>lastprice</code> (SEP-40). Nothing is signed.
      </p>
      {!q.data ? (
        <Loading what="Reading mainnet oracles…" />
      ) : (
        <div className="row">
          {MAINNET.usdc.map((s, i) => {
            const r = q.data[i];
            return (
              <div className="oracle-tile" key={s.oracle}>
                <div className="muted">{s.name}</div>
                <div className="big">{r ? `$${r.price.toFixed(4)}` : "n/a"}</div>
                <div className="muted small">
                  {r ? `updated ${ago(r.timestamp)}` : "no reading"} ·{" "}
                  <a href={`${MAINNET.explorer}/contract/${s.oracle}`} target="_blank" rel="noreferrer">
                    contract ↗
                  </a>
                </div>
              </div>
            );
          })}
          <div className="oracle-tile">
            <div className="muted">Trigger level</div>
            <div className="big">$0.9700</div>
            <div className="muted small">2 fresh oracles must agree</div>
          </div>
        </div>
      )}
    </section>
  );
}

function MarketCard({ market, onOpen }) {
  const q = usePolling(
    async () => {
      const [pool, config] = await Promise.all([view(market.pool, "pool"), view(market.pool, "config")]);
      return { pool, config };
    },
    [market.pool],
    15_000,
  );
  if (!q.data) return <div className="card"><Loading /></div>;
  const { pool, config } = q.data;
  const util = utilization(pool);
  const free = pool.capital - pool.locked;
  return (
    <div className={`card ${market.live ? "" : "card-past"}`}>
      <div className="card-head">
        <div>
          <div className="card-title">
            {market.symbol} <span className="muted">· {market.live ? "live testnet pool" : market.name}</span>
          </div>
          <ContractLink id={market.pool}>pool contract ↗</ContractLink>
        </div>
        <PhaseBadge phase={pool.phase.tag} />
      </div>
      <div className="stats">
        <Stat label="Pool capital" value={`${tokens(pool.capital, 0)} TUSDC`} />
        <Stat label="Free to underwrite" value={`${tokens(free > 0n ? free : 0n, 0)}`} />
        <Stat label="Utilization" value={pct(util, 1)} />
        <Stat label="Premium now" value={`${pct(aprFor(config, util), 2)} / yr`} hint="rises as the pool fills" />
        <Stat label="Max payout" value={pct(config.max_loss_bps, 0)} hint="of the amount covered" />
        <Stat label="Policies sold" value={String(pool.next_policy_id - 1n)} />
      </div>
      {market.live ? (
        <div className="card-actions">
          <button className="primary" onClick={() => onOpen("buy")} disabled={pool.phase.tag !== "Normal"}>
            Buy cover
          </button>
          <button onClick={() => onOpen("underwrite")}>Underwrite</button>
          <button className="link" onClick={() => onOpen("inspector")}>
            Inspect oracles →
          </button>
        </div>
      ) : (
        <div className="card-past-note">
          <p>
            A finished run of <code>npm run demo</code>: two oracles crashed, the pool triggered, a policy was paid and a late one refunded.
            Every step is on-chain:
          </p>
          <ul className="proof">
            {market.proof?.slice(-8).map(([label, link]) => (
              <li key={link}>
                <TxLink hash={link.split("/tx/")[1]}>{label}</TxLink>
              </li>
            ))}
          </ul>
          <button className="link" onClick={() => onOpen("inspector")}>
            See its trigger timeline →
          </button>
        </div>
      )}
      {pool.phase.tag !== "Normal" && market.live && (
        <p className="muted small">Cover sales and deposits pause while a depeg is watched or after a trigger.</p>
      )}
      <p className="muted small">Trigger: {usd(config.strike, 2)} · {config.min_agree} oracles must agree</p>
    </div>
  );
}
