import { useCallback, useEffect, useState } from "react";
import { MARKETS, accountUrl } from "./config.js";
import { tokens, short } from "./format.js";
import { useBalance, useMarket } from "./hooks.js";
import { addTrustline, explain, send, trustlineExists } from "./stellar.js";
import { connectDemoWallet, connectKitWallet, disconnect, restoreWallet } from "./wallet.js";
import { Badge, Notice, TxLink } from "./components/ui.jsx";
import Markets from "./components/Markets.jsx";
import BuyCover from "./components/BuyCover.jsx";
import Underwrite from "./components/Underwrite.jsx";
import Policies from "./components/Policies.jsx";
import Inspector from "./components/Inspector.jsx";

const TABS = [
  ["markets", "Markets"],
  ["buy", "Buy cover"],
  ["underwrite", "Underwrite"],
  ["policies", "My policies"],
  ["inspector", "Oracle inspector"],
];

export default function App() {
  const [tab, setTab] = useState(() => {
    const t = location.hash.slice(1);
    return TABS.some(([id]) => id === t) ? t : "markets";
  });
  const [marketIx, setMarketIx] = useState(0);
  const market = MARKETS[marketIx];
  const [wallet, setWallet] = useState(null);
  const [connecting, setConnecting] = useState(false);
  const [walletError, setWalletError] = useState(null);
  const [activity, setActivity] = useState([]);
  const [activityOpen, setActivityOpen] = useState(false);

  const state = useMarket(market);
  const balance = useBalance(market.collateral, wallet?.address);

  useEffect(() => {
    restoreWallet().then((w) => w && setWallet(w), () => {});
  }, []);
  useEffect(() => {
    history.replaceState(null, "", `#${tab}`);
  }, [tab]);
  useEffect(() => {
    const onHash = () => {
      const t = location.hash.slice(1);
      if (TABS.some(([id]) => id === t)) setTab(t);
    };
    addEventListener("hashchange", onHash);
    return () => removeEventListener("hashchange", onHash);
  }, []);

  const connect = async (how) => {
    setConnecting(true);
    setWalletError(null);
    try {
      setWallet(how === "demo" ? await connectDemoWallet() : await connectKitWallet());
    } catch (e) {
      setWalletError(explain(e));
    } finally {
      setConnecting(false);
    }
  };

  /**
   * Run one wallet action, log it with its explorer link, then refresh.
   * `fn` returns `{ hash, result }`. Returns the result, or undefined on failure.
   */
  const run = useCallback(
    async (label, fn, kind = "pool") => {
      const id = crypto.randomUUID();
      setActivity((a) => [{ id, label, status: "pending" }, ...a].slice(0, 12));
      try {
        const { hash, result } = await fn();
        setActivity((a) => a.map((x) => (x.id === id ? { ...x, status: "done", hash } : x)));
        return result ?? true;
      } catch (e) {
        setActivity((a) => a.map((x) => (x.id === id ? { ...x, status: "failed", error: explain(e, kind) } : x)));
        return undefined;
      } finally {
        state.reload();
        balance.reload();
      }
    },
    [state, balance],
  );

  const ctx = { market, state, wallet, balance: balance.data ?? 0n, run, setTab };

  return (
    <div className="app">
      <header className="top">
        <div className="brand">
          <svg viewBox="0 0 32 32" width="28" height="28" aria-hidden="true">
            <path d="M16 2 4 7v8c0 7.5 5 13 12 15 7-2 12-7.5 12-15V7z" fill="currentColor" />
            <path d="m10 16 4 4 8-8" stroke="#fff" strokeWidth="2.6" fill="none" strokeLinecap="round" />
          </svg>
          <div>
            <div className="brand-name">PegShield</div>
            <div className="brand-tag">Depeg cover for Stellar stablecoins</div>
          </div>
        </div>
        <WalletBox
          wallet={wallet}
          market={market}
          balance={balance.data}
          connecting={connecting}
          onConnect={connect}
          onDisconnect={async () => {
            await disconnect(wallet);
            setWallet(null);
          }}
          run={run}
        />
      </header>
      {walletError && <Notice tone="error">{walletError}</Notice>}

      <div className="testnet-bar">
        Testnet demo. Collateral is test USDC (TUSDC) with no value. Two of the three price sources are{" "}
        <strong>scripted</strong> so a depeg can be replayed; the Oracle inspector labels each one.
      </div>

      <nav className="tabs" role="tablist">
        {TABS.map(([id, label]) => (
          <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? "on" : ""} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
        {MARKETS.length > 1 && (
          <select className="market-pick" value={marketIx} onChange={(e) => setMarketIx(Number(e.target.value))} aria-label="Market">
            {MARKETS.map((m, i) => (
              <option key={m.pool} value={i}>
                {m.symbol}: {m.live ? "live pool" : m.name}
              </option>
            ))}
          </select>
        )}
      </nav>

      <main className="content">
        {state.error && !state.data && <Notice tone="error">Couldn't read the pool: {explain(state.error)}</Notice>}
        {tab === "markets" && <Markets {...ctx} onPick={setMarketIx} />}
        {tab === "buy" && <BuyCover {...ctx} />}
        {tab === "underwrite" && <Underwrite {...ctx} />}
        {tab === "policies" && <Policies {...ctx} />}
        {tab === "inspector" && <Inspector {...ctx} />}
      </main>

      {activity.length > 0 && (
        <aside className="activity" aria-live="polite">
          <div className="activity-head">
            <button className="link activity-toggle" onClick={() => setActivityOpen((o) => !o)} aria-expanded={activityOpen}>
              Your transactions ({activity.length}) {activityOpen ? "▾" : "▸"}
            </button>
            <button className="link" onClick={() => setActivity([])}>
              clear
            </button>
          </div>
          {(activityOpen ? activity : activity.slice(0, 1)).map((a) => (
            <div key={a.id} className={`activity-row ${a.status}`}>
              <span className="dot" />
              <span className="activity-label">{a.label}</span>
              {a.status === "pending" && <span className="muted">signing / confirming…</span>}
              {a.status === "done" && (a.hash ? <TxLink hash={a.hash}>view on explorer ↗</TxLink> : <span className="muted">no change needed</span>)}
              {a.status === "failed" && <span className="error-text">{a.error}</span>}
            </div>
          ))}
        </aside>
      )}

      <footer className="foot">
        Every pool number on this page is read live from Stellar testnet; the mainnet peg panel reads mainnet
        oracles. Nothing here is investment advice.{" "}
        <a href="https://github.com/Alafedoyinsola/pegshield" target="_blank" rel="noreferrer">
          Source code
        </a>
      </footer>
    </div>
  );
}

function WalletBox({ wallet, market, balance, connecting, onConnect, onDisconnect, run }) {
  const [trusted, setTrusted] = useState(null);
  useEffect(() => {
    setTrusted(null);
    if (wallet && market.collateralIssuer) {
      trustlineExists(wallet.address, market.collateralCode, market.collateralIssuer).then(setTrusted, () => setTrusted(null));
    }
  }, [wallet, market]);

  if (!wallet) {
    return (
      <div className="wallet">
        <button className="primary" disabled={connecting} onClick={() => onConnect("demo")}>
          {connecting ? "Connecting…" : "Try with a demo wallet"}
        </button>
        <button disabled={connecting} onClick={() => onConnect("kit")}>
          Connect wallet
        </button>
      </div>
    );
  }

  // A real wallet signs each transaction in its own click. Popup wallets (Albedo) open a window per
  // signature, and browsers block a window opened long after the click: chaining the drip after the
  // trustline confirmed left the drip waiting on a popup that never appeared.
  const needsTrustline = trusted === false;
  const oneClickSetup = wallet?.kind === "demo";
  const getTokens = async () => {
    if (needsTrustline) {
      const ok = await run(`Add ${market.collateralCode} trustline`, async () => ({
        hash: await addTrustline(wallet, market.collateralCode, market.collateralIssuer),
      }));
      if (!ok) return;
      setTrusted(true);
      if (!oneClickSetup) return;
    }
    await run("Get 10,000 test USDC from the faucet", () => send(market.faucet, "drip", { to: wallet.address }, wallet), "faucet");
  };

  return (
    <div className="wallet">
      <div className="wallet-info">
        <a href={accountUrl(wallet.address)} target="_blank" rel="noreferrer" className="mono">
          {short(wallet.address)}
        </a>
        <Badge tone={wallet.kind === "demo" ? "warn" : "ok"} title={wallet.kind === "demo" ? "Testnet key kept in this browser" : undefined}>
          {wallet.label}
        </Badge>
        <div className="wallet-balance">{tokens(balance ?? 0n)} TUSDC</div>
      </div>
      {market.faucet && (
        <button
          onClick={getTokens}
          title={
            needsTrustline && !oneClickSetup
              ? `Step 1 of 2: lets your account hold ${market.collateralCode}. Then click Get test USDC.`
              : "Mints test USDC to you. Once per hour."
          }
        >
          {needsTrustline && !oneClickSetup ? `Add ${market.collateralCode} trustline` : "Get test USDC"}
        </button>
      )}
      <button className="link" onClick={onDisconnect}>
        Disconnect
      </button>
    </div>
  );
}
