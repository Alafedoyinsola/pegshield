import { useEffect, useState } from "react";
import { BPS, now, pct, span, toUnits, tokens, usd } from "../format.js";
import { send, view, explain } from "../stellar.js";
import { Field, Loading, Notice, PhaseBadge, Stat } from "./ui.jsx";

export default function BuyCover({ market, state, wallet, balance, run, setTab }) {
  const [amount, setAmount] = useState("5000");
  const [days, setDays] = useState("30");
  const [quote, setQuote] = useState(null);
  const [quoteError, setQuoteError] = useState(null);
  const [busy, setBusy] = useState(false);

  const covered = toUnits(amount);
  const duration = BigInt(Math.round(Number(days) * 86_400) || 0);

  useEffect(() => {
    setQuote(null);
    setQuoteError(null);
    if (!covered || covered <= 0n || duration <= 0n) return;
    const t = setTimeout(() => {
      view(market.pool, "quote", { covered, duration }).then(setQuote, (e) => setQuoteError(explain(e)));
    }, 350);
    return () => clearTimeout(t);
  }, [market.pool, amount, days, state.data?.pool.capital]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!state.data) return <Loading />;
  const { config, pool } = state.data;
  if (!market.live) return <Notice>This is a finished demo pool. Switch to the live pool to buy cover.</Notice>;

  const minDays = Number(config.min_duration) / 86_400;
  const maxDays = Number(config.max_duration) / 86_400;
  const maxPayout = covered ? (covered * BigInt(config.max_loss_bps)) / BigInt(BPS) : 0n;
  const startsAt = now() + Number(config.activation_delay);
  const canBuy = wallet && quote && pool.phase.tag === "Normal" && !busy;

  const buy = async () => {
    setBusy(true);
    const id = await run(
      `Buy ${tokens(covered, 0)} TUSDC of cover for ${days} days`,
      () => send(market.pool, "buy", { buyer: wallet.address, covered, duration }, wallet),
      "spend",
    );
    setBusy(false);
    if (id) setTab("policies");
  };

  return (
    <div className="split">
      <section className="panel">
        <div className="panel-head">
          <h2>Buy {market.symbol} depeg cover</h2>
          <PhaseBadge phase={pool.phase.tag} />
        </div>
        <Field label="Amount to cover (TUSDC)" hint={`Minimum ${tokens(config.min_cover, 0)}`}>
          <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </Field>
        <Field label="Days" hint={`Between ${span(Number(config.min_duration))} and ${maxDays} days`}>
          <input inputMode="decimal" value={days} onChange={(e) => setDays(e.target.value)} />
        </Field>
        <div className="presets">
          {[7, 30, 90].filter((d) => d >= minDays && d <= maxDays).map((d) => (
            <button key={d} className={`chip ${days === String(d) ? "on" : ""}`} onClick={() => setDays(String(d))}>
              {d} days
            </button>
          ))}
        </div>

        {quoteError && <Notice tone="error">{quoteError}</Notice>}
        {quote && (
          <div className="quote">
            <Stat label="Premium" value={`${tokens(quote.premium)} TUSDC`} hint={`${pct(quote.apr_bps)} a year, prorated`} />
            <Stat label="Pool use after you" value={pct(quote.utilization_bps, 1)} hint="higher use, higher premium" />
            <Stat label="Payout cap" value={`${tokens(maxPayout, 0)} TUSDC`} hint={`${pct(config.max_loss_bps, 0)} of the amount covered`} />
          </div>
        )}

        {!wallet ? (
          <Notice>Connect a wallet (or use the demo wallet) to buy.</Notice>
        ) : quote && balance < quote.premium ? (
          <Notice tone="warn">Your balance is {tokens(balance)} TUSDC. Use “Get test USDC” at the top first.</Notice>
        ) : null}
        <button className="primary wide" disabled={!canBuy} onClick={buy}>
          {busy ? "Waiting for signature…" : quote ? `Pay ${tokens(quote.premium)} TUSDC and buy cover` : "Buy cover"}
        </button>
      </section>

      <section className="panel explain">
        <h3>What you're buying</h3>
        <ul>
          <li>
            Cover starts <b>{span(Number(config.activation_delay))}</b> after purchase (about {new Date(startsAt * 1000).toLocaleTimeString()}).
            The delay stops anyone buying once a depeg is already visible. If the depeg began before your cover started, you get your premium back.
          </li>
          <li>
            A payout needs <b>{config.min_agree} fresh oracles</b> below <b>{usd(config.strike, 2)}</b> for at least{" "}
            <b>{span(Number(config.trigger_window))}</b>, checked at least {config.min_observations} times.
          </li>
          <li>
            You're paid <b>amount × (1 − depeg price)</b>, using the average price over the watch window, up to{" "}
            {pct(config.max_loss_bps, 0)} of the amount. Example: 10,000 covered at an average of $0.92 pays 800.
          </li>
          <li>
            Payout is automatic: anyone (usually a keeper bot) can call <code>settle</code>, and the money can only go to you.
          </li>
        </ul>
        <p className="muted small">Testnet timings are shortened so a whole cycle fits in a demo. Production windows would be hours.</p>
      </section>
    </div>
  );
}
