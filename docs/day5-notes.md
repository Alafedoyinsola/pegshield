# Days 5–6: web app (2026-12-20)

All five planned screens are built and were checked in a browser against testnet. Run it with `npm run app` (Vite) or `npm run app:build` (static files in `dist/`, with relative paths for GitHub Pages).

## New contract: `contracts/test_faucet` (1 test, 32 in total now)
It becomes the admin of the test collateral's Stellar Asset Contract. `drip(to)` mints a fixed amount (10,000 TUSDC) once per hour per address; the address must sign. So the web app can hand out test money **without holding any admin key**, and nobody can mint TUSDC any other way.

## New script: `npm run deploy:app` → `deployments/app.json`
A **long-lived** testnet set for the app, separate from the throwaway contracts `npm run demo` deploys:
- A fresh TUSDC issuer each time. It mints the seed capital, then hands the mint right to the faucet for good.
- A seed LP deposit of 250,000 and a seed policy of 40,000 for 30 days.
- A price guard: real Reflector testnet USDC (15-min freshness) plus two scripted feeds. The scripted feeds have a 7-day freshness limit, because they only move when someone replays a crash.
- App timings: observe every 60 s, 10-min window, at least 5 observations, 5-min activation, 10-min LP cooldown.

| | ID |
|---|---|
| Pool | `CC65JCQNCY6HA3UGGIUAUSGATI3BZKR2NMIOOQI2FL6GGYVYEEVHPPS3` |
| Guard | `CDCGNW2HO72JDBGN7KM3HRNEE3IHDB3QBV35N252K36HEY6LOYGPGLMJ` |
| TUSDC (SAC) | `CDCNRYS3L23ANTCGSFCFHBRGPVTTXSY2W5NFRXLE4SSJKUJOUW7TP2KB` |
| Faucet | `CCST5QKKXNETR7F35BLHTH3TT3W42XGRALVAG2YA5RGI7CMD3XOMXY2U` |

Two earlier attempts left orphaned testnet contracts (pools `CDRVGHVH…` and the one from the failed second run). They aren't referenced anywhere.

`npm run replay -- crash 3 --app` / `reset --app` now drive the app's feeds. **A triggered pool stays triggered**, so on the app pool, reset before the 10-minute window ends unless you mean to end that pool.

## App (`app/`): React 19 + Vite 8, no generated bindings
- Contract clients come from `contract.Client.from()`, which reads each contract's spec from chain once. Contract IDs are imported from `deployments/app.json`, plus `demo-latest.json` (if present), which appears as a finished "Demo run" market.
- **Wallets:**
  - "Try with a demo wallet": a testnet key in localStorage, funded by Friendbot and reconnected on reload.
  - "Connect wallet": Stellar Wallets Kit 2.8 (Freighter, xBull, Lobstr…). It is lazy-loaded, so its large bundle only loads when chosen.
- **Get test USDC:** adds the trustline if missing (a classic transaction signed by the wallet), then calls the faucet.
- **Screens:**
  - **Markets:** a live **mainnet** USDC price from Reflector and RedStone (simulation only; the mainnet RPC allows browser requests), plus pool cards with capital, free capital, utilization, current APR (the same integer curve as the contract) and phase badge. The demo-run card lists its on-chain proof links.
  - **Buy cover:** amount and days, a live `quote` as you type, then sign. Explains activation, trigger rules and the payout formula.
  - **Underwrite:** position, deposit, request withdrawal, cooldown countdown, and why a withdrawal is blocked (Watch, or capital locked behind active cover).
  - **My policies:** status, coverage window, payout, and a Claim/Close button when `settle` would succeed. The demo pool lists all of its policies.
  - **Oracle inspector:** each source's price, age, freshness limit and verdict (Fresh, or Stale/Missing/Invalid/Failed with the reason it was ignored), each labelled **real** or **scripted**; the guard's verdict; Watch progress; a "Run a keeper step" (`observe`) button; and a **timeline of pool events** with transaction links.
- Every transaction appears in a "Your transactions" panel with a stellar.expert link.

## Checked in the browser (built-in browser, testnet, demo wallet)
1. Connect demo wallet → **Get test USDC**: trustline added and 10,000 TUSDC received (2 transactions).
2. Buy 5,000 cover for 30 days: quote 11.79 (2.87%/yr) → bought → policy #2 shown as "starts in 5 min".
3. Deposit 1,000 → 999.59 shares worth 1,000.00. The share value was 1.000413 after premiums, so the late LP correctly gets fewer shares.
4. Request withdrawal → "Ready in 10 min", Withdraw disabled until then.
5. `replay crash --app`, then **Run a keeper step** in the app → guard DEPEGGED (2/3 below) → pool **Watch**, progress bar shown.
6. `replay reset --app`, then keeper step → **"Price recovered: back to Normal"** in the timeline. The live pool is healthy again.
7. Finished demo market: the timeline shows Watch → 4 observations → TRIGGERED $0.9411 → Paid 1,177.50 / Refunded 3.08 → LP exit.
8. Phone width (375 px): layout stacks correctly. Fresh load: no console errors. `npm run app:build`: clean.

## Bugs found and fixed while checking
- **Empty timeline:** the RPC scans a limited ledger range per `getEvents` call and can return an empty page with a cursor. The loop now follows the cursor to the chain tip and caches it per pool, so refreshes only fetch new events.
- Deploy script: the seed LP deposited its whole balance and couldn't pay the seed premium (token error #10). It now mints a little extra. Contract errors are no longer retried (they won't change on retry).
- Re-running the deploy with the same issuer failed, because that token's mint right already belonged to the old faucet. The deploy now uses a fresh issuer each run.
- Activity panel covered content → it now collapses to its latest entry. Hash links (`#buy`) now switch tabs.

## Not done / not verified
- **Real-wallet signing wasn't tested**: no wallet extension in the test browser. The kit's modal and its `signTransaction` are wired per the kit's README, and the demo wallet uses the same `signTransaction` interface.
- Not hosted yet (GitHub Pages is a day-7/8 item). The main bundle is 880 kB (210 kB gzipped), mostly the Stellar SDK.
- No keeper runs against the app pool. A judge can press "Run a keeper step", or run `npm run keeper -- CC65JCQN…` locally.
