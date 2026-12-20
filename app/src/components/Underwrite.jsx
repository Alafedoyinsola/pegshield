import { useEffect, useState } from "react";
import { aprFor, now, pct, span, toUnits, tokens, utilization } from "../format.js";
import { usePolling } from "../hooks.js";
import { send, view } from "../stellar.js";
import { Field, Loading, Notice, PhaseBadge, Stat } from "./ui.jsx";

function useClock() {
  const [t, setT] = useState(now());
  useEffect(() => {
    const i = setInterval(() => setT(now()), 1000);
    return () => clearInterval(i);
  }, []);
  return t;
}

export default function Underwrite({ market, state, wallet, balance, run }) {
  const [amount, setAmount] = useState("1000");
  const t = useClock();
  const position = usePolling(
    async () => (wallet ? view(market.pool, "position", { lp: wallet.address }) : null),
    [market.pool, wallet?.address, state.data?.pool.capital, state.data?.pool.shares],
    15_000,
  );

  if (!state.data) return <Loading />;
  const { config, pool } = state.data;
  const pos = position.data;
  const phase = pool.phase.tag;
  const free = pool.capital - pool.locked;
  const sharePrice = pool.shares > 0n ? Number(pool.capital) / Number(pool.shares) : 1;
  const util = utilization(pool);
  const deposit = toUnits(amount);
  const refresh = () => position.reload();

  const pending = pos && pos.requested_shares > 0n;
  const waitLeft = pending ? Number(pos.ready_at) - t : 0;
  // A request can be used for one cooldown length after it's ready, then expires.
  const windowLeft = pending ? Number(pos.ready_at) + Number(config.lp_cooldown) - t : 0;
  const expired = pending && windowLeft < 0;
  const requestedValue = pending && pool.shares > 0n ? (pos.requested_shares * pool.capital) / pool.shares : 0n;
  const withdrawBlocked =
    phase === "Watch"
      ? "Withdrawals pause while a possible depeg is watched."
      : requestedValue > free
        ? `Only ${tokens(free)} TUSDC is free right now; the rest backs active cover until it ends or is settled.`
        : null;

  return (
    <div className="split">
      <section className="panel">
        <div className="panel-head">
          <h2>Underwrite {market.symbol} cover</h2>
          <PhaseBadge phase={phase} />
        </div>
        <div className="stats">
          <Stat label="Pool capital" value={`${tokens(pool.capital, 0)}`} />
          <Stat label="Backing active cover" value={`${tokens(pool.locked, 0)}`} hint={`${pct(util, 1)} used`} />
          <Stat label="Premium rate now" value={`${pct(aprFor(config, util))} / yr`} />
          <Stat label="Share value" value={sharePrice.toFixed(6)} hint="TUSDC per share; started at 1" />
        </div>

        {!market.live ? (
          <Notice>This is a finished demo pool. Switch to the live pool to underwrite.</Notice>
        ) : !wallet ? (
          <Notice>Connect a wallet (or use the demo wallet) to deposit.</Notice>
        ) : (
          <>
            <h3>Your position</h3>
            {!pos ? (
              <Loading />
            ) : (
              <div className="stats">
                <Stat label="Your shares" value={tokens(pos.shares)} />
                <Stat label="Worth now" value={`${tokens(pos.value)} TUSDC`} />
                <Stat label="Share of pool" value={pool.shares > 0n ? pct(Number((pos.shares * 10_000n) / pool.shares), 2) : "0%"} />
              </div>
            )}

            <h3>Deposit</h3>
            <Field label="Amount (TUSDC)" hint={`Wallet balance ${tokens(balance)}`}>
              <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
            </Field>
            <button
              className="primary wide"
              disabled={!deposit || deposit <= 0n || phase !== "Normal"}
              onClick={async () => {
                await run(`Deposit ${tokens(deposit, 0)} TUSDC`, () => send(market.pool, "deposit", { lp: wallet.address, amount: deposit }, wallet), "spend");
                refresh();
              }}
            >
              Deposit
            </button>
            {phase !== "Normal" && <p className="muted small">Deposits are closed while the pool is {phase.toLowerCase()}.</p>}

            <h3>Withdraw</h3>
            {pos && pos.shares === 0n && !pending && <p className="muted">Nothing to withdraw yet.</p>}
            {pos && pos.shares > 0n && (!pending || expired) && (
              <>
                {expired && <Notice tone="warn">Your last request expired because it wasn't used within its window. Request again.</Notice>}
                <p className="muted">
                  Withdrawing takes two steps: request, then wait {span(Number(config.lp_cooldown))}. You then have another{" "}
                  {span(Number(config.lp_cooldown))} to withdraw before the request expires. This stops LPs keeping an exit ready and leaving the
                  moment a depeg starts.
                </p>
                <button
                  onClick={async () => {
                    await run("Request withdrawal of all shares", () =>
                      send(market.pool, "request_withdraw", { lp: wallet.address, shares: pos.shares }, wallet),
                    );
                    refresh();
                  }}
                >
                  Request withdrawal of all shares ({tokens(pos.value)} TUSDC)
                </button>
              </>
            )}
            {pending && !expired && (
              <div className="withdraw-box">
                <div>
                  Requested: <b>{tokens(pos.requested_shares)}</b> shares, worth about <b>{tokens(requestedValue)} TUSDC</b>.
                </div>
                {waitLeft > 0 ? (
                  <div className="countdown">Ready in {span(waitLeft)}</div>
                ) : withdrawBlocked ? (
                  <Notice tone="warn">{withdrawBlocked}</Notice>
                ) : (
                  <div className="countdown">Withdraw within {span(windowLeft)}, or the request expires</div>
                )}
                <button
                  className="primary"
                  disabled={waitLeft > 0 || !!withdrawBlocked}
                  onClick={async () => {
                    await run("Withdraw", () => send(market.pool, "withdraw", { lp: wallet.address }, wallet));
                    refresh();
                  }}
                >
                  Withdraw
                </button>
              </div>
            )}
          </>
        )}
      </section>

      <section className="panel explain">
        <h3>How underwriting works</h3>
        <ul>
          <li>Your deposit buys pool shares. Every premium goes into the pool, so each share is worth more over time.</li>
          <li>
            If a depeg is confirmed, payouts come out of the pool, and every LP shares the loss in proportion to their shares. A single
            payout is capped at {pct(config.max_loss_bps, 0)} of the amount covered, and the pool never sells more cover than it can pay at that cap.
          </li>
          <li>Money backing active cover stays in the pool until that cover ends or is settled.</li>
          <li>
            The admin has no function to move funds or change these rules. It can upgrade the contract code, which is a trust
            assumption on this testnet build; a mainnet version would put upgrades behind a timelock.
          </li>
        </ul>
      </section>
    </div>
  );
}
