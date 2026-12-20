# Day 8: hardening, a second market, submission prep (2026-12-20)

## Review findings and fixes

**1. A withdrawal request never expired (contract).**
`request_withdraw` then `withdraw` had a cooldown but no deadline. An LP could request once, wait out the cooldown, and keep the request armed indefinitely: the cooldown then protected nobody, because the LP could leave the instant a depeg looked likely (before the first `observe` opens a watch).
- **Fix.** A request can be used from `ready_at` for one more `lp_cooldown`, then fails with the new error `RequestExpired = 16`. The LP has to request again, which restarts the cooldown.
- **Test.** `withdraw_requests_expire_after_one_window` covers expiry, re-request and the last valid second. cover_pool now has 16 tests, and all 33 pass.
- **Live pool.** It was upgraded in place with the admin-only `upgrade` (`npm run upgrade:app`, new). Pool state before and after was compared and is identical. Upgrade tx `4e0ce5fc…`.
- **Checked on-chain.** An old demo-wallet request from earlier today now fails to simulate with `Error(Contract, #16)`, and the app shows "Your last request expired… Request again." The withdraw box also says how long is left in the window.

**2. Contract errors from simulation were returned as values, not thrown (scripts and app).**
In JS SDK 17, a simulated call that fails with a contract error gives `tx.result = Err({message})`. That message is the error's doc comment and can be empty, and the error number is dropped. It doesn't throw.
- **Effect.** Some reads quietly returned an `Err` object, e.g. an oversized `quote`, or `withdraw` on an expired request.
- **Fix.** `resultOf(tx)` in both `scripts/lib/stellar.mjs` and `app/src/stellar.js` unwraps `Ok` and throws on `Err`, keeping `[Error(Contract, #N)]` from the raw simulation, so `explain()` and the keeper's TooSoon check still match.
- **Checked.**
  - The keeper still gets "observe skipped (TooSoon)".
  - An oversized quote in the app now shows "The pool doesn't have enough free capital…".
  - A full `npm run demo` on the new code passed with the same numbers: Paid 1,177.5, Refunded 3.08, LP 98,833.89 ([log](demo-run-2026-12-20-day8.log)).

**3. A brand-new real wallet couldn't transact (app).**
A fresh Freighter testnet account doesn't exist on-chain until funded, so the trustline (or any call) would fail with "account not found". `connectKitWallet` now funds an unknown account through Friendbot, as the demo wallet already did.

**4. A wrong-network wallet got a raw error (app).**
`explain()` now maps passphrase or wrong-network messages to "Your wallet is on another network. Switch it to Testnet…". The pattern is narrow on purpose: an earlier draft also matched the app's own "The network rejected…" text.

The README's abbreviated USDC pool ID had the wrong ending (it pointed to the right contract). It is fixed in the new market table.

## Second live market: USDT

- `deploy-app.mjs` now has `--add-market SYMBOL`. It reuses the existing TUSDC collateral and faucet and deploys two scripted feeds keyed `Other(SYMBOL)`, a guard reading Reflector testnet `Other(SYMBOL)` plus the feeds, and a pool with the app config.
- It seeds the pool from 5 faucet drips (50,000), because the faucet is the only minter. The seed policy is 10,000 for 30 days.
- Why TUSDC payouts: cover should pay in something other than the coin that broke.
- `replay.mjs` takes `--market USDT` with `--app`, and `setFeeds` takes the asset key.
- Reflector testnet lists USDT (at $0.9993 today), plus DAI and EURC. PYUSD returns null.
- Deployed: pool `CCMN4K5E…WW4XA7B`, guard `CCEZIH6L…MOBUK4O`, feeds `CCKZTT6S…` / `CAUDPAKS…`.
- First `observe`: Normal, 3 of 3 sources fresh, median $1.0000.
- The app picked the market up from `app.json` with no UI change; the cards and inspector were checked in the browser.

## Submission prep
[`submission-kit.md`](submission-kit.md) has:
- a 9-step real-wallet checklist (Freighter on testnet) for the user to run,
- a 2-minute video script,
- draft text for the DoraHacks fields.

## Not done or not verified
- Signing with a real wallet extension is still untested; that is checklist step 1–9.
- These changes are committed locally. The live Pages site updates when they're pushed.
- Orphaned helper accounts `appFunderUSDT0..4` (testnet, empty) remain in `.demo/accounts.json` (git-ignored). They hold only Friendbot test XLM.

# Day 9: pre-submission checks (2026-12-20)

- **Hackathon rules, re-read on the page:** public repo with a README (what, who, how to run, what's mocked), contract IDs or tx hashes, a "How to run" or AGENTS.md (a live link counts too). The video is optional. Only hackathon-period work is scored. The requirements table is in [submission-kit.md](submission-kit.md).
- **Fresh clone from GitHub** (66 files):
  - `npm ci` and `npm run app:build` OK.
  - `cargo test --lib`: 33 pass.
  - The keeper `--once` on the USDT pool: Normal.
  - One link failure on the first try came from low disk space (0.8 GB free). Retried, it passed. The README and AGENTS now note the space needed.
- **Links:** 31 URLs and 13 relative links checked. Every stellar.expert tx and contract link was confirmed on the testnet RPC, because the explorer shows any ID. The only failures were expected: DoraHacks and the RPC endpoints refuse a plain GET. The live-app URL is now a proper Markdown link.
- **Naming:** the hackathon notes that Freighter is now **Varial**, and Wallets Kit 2.8 ships a Varial module. The README, the wallet comment and the checklist now say "Varial (formerly Freighter)".
- **README:** adds "Environment variables: none".
