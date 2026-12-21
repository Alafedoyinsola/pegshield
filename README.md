# PegShield

**Depeg cover for Stellar stablecoins.** Buyers pay a small premium. Liquidity providers earn it. If at least two independent price oracles see the coin below $0.97 for a whole watch window, every active policy pays out on-chain. There is no claim form and no committee.

Built for [Stellar Hacks: Full Orbit](https://dorahacks.io/hackathon/stellar-hacks-full-orbit). Soroban contracts in Rust, a Node demo, and a React app, all running on Stellar testnet.

**Live app: [alafedoyinsola.github.io/pegshield](https://alafedoyinsola.github.io/pegshield/)** (testnet). Click *Try with a demo wallet*, then *Get test USDC*: no install needed.

**Demo video (1:52): [docs/pegshield-demo.mp4](docs/pegshield-demo.mp4)**. It was recorded from the live app on testnet and shows the mainnet prices, a cover purchase, the price guard, a full trigger, and the `npm run demo` log. The narration is a synthetic voice, with captions.

> **Run the whole story in one command:** `npm install && npm run demo` deploys fresh contracts and plays out a depeg on testnet in about 8 minutes, printing an explorer link for every transaction. You need only Node 22.12+: no Rust, no Stellar CLI, no wallet.

---

## The problem

Stellar now carries several dollar stablecoins. On mainnet the RedStone oracle prices USDC, PYUSD, USDT0 and USDe as Stellar tokens (see [docs/day0-oracle-notes.md](docs/day0-oracle-notes.md)). Anyone holding them (a treasury, a payments app, a Blend lender, a remittance user) carries depeg risk, and today there is no on-chain way to hedge it on Stellar.

**Who it's for**
- **Holders**, who want a fixed-cost hedge: pay ~2–15% a year, and if the peg breaks, get paid automatically.
- **LPs**, who want yield for underwriting a risk they can price.
- **Protocols** (lending markets, wallets), which could bundle cover for their users through the same contract calls.

## How it works

```mermaid
flowchart LR
  subgraph Oracles["Price sources (SEP-40)"]
    R[Reflector]
    S1[Source 2]
    S2[Source 3]
  end
  G["peg_oracle<br/>price guard<br/>k-of-n fresh sources below strike?"]
  P["cover_pool<br/>LP shares · premiums · policies<br/>Normal → Watch → Triggered"]
  K((keeper<br/>anyone))
  B[Buyer]
  L[LP]
  R --> G
  S1 --> G
  S2 --> G
  K -- "observe()" --> P
  P -- "check(strike, k)" --> G
  K -- "settle_many(ids)" --> P
  B -- "buy(covered, days)" --> P
  L -- "deposit / withdraw" --> P
  P -- "payout or refund<br/>(owner only)" --> B
```

1. **Buy cover.** Choose an amount and a duration and pay the premium. The APR follows a kinked curve on pool utilization (2% → 15% at 80% → 50% at 100%). Cover starts after an **activation delay**, so nobody can buy once a depeg is already visible.
2. **Observe.** Anyone (in practice a keeper bot) calls `observe()` at most once per interval. The pool asks the **price guard** one question: *do at least `k` fresh sources put the coin below the strike?*
   - The guard reads each SEP-40 source's `lastprice` and normalizes decimals.
   - A source that is **stale** (older than its own freshness limit), **missing**, **malformed** (zero, negative or future-dated) or **failing** is skipped, never trusted.
   - Too little fresh data **never triggers and never resets** anything.
3. **Watch, then trigger.** The first "depegged" answer opens a **watch window**. The pool triggers only when the window has fully passed **and** enough observations agree. One fresh "peg holds" answer closes the watch. The settle price is the **average** over the window, so one bad final reading can't inflate payouts.
4. **Settle.** `settle` / `settle_many` can be called by anyone, and money only ever goes to the policy owner:
   - cover active when the depeg began → **Paid** `covered × (1 − settle price)`, capped at 30%;
   - cover that hadn't started yet → **Refunded** (premium back);
   - otherwise → **Expired**.
5. **LPs** deposit for pool shares. Premiums raise the share value and payouts lower it. A withdrawal is a request followed by a **cooldown**, must then be used within one more cooldown length or it **expires** (so no LP can keep an exit armed for the moment a depeg starts), is **frozen during a watch**, and can only take capital that isn't backing active cover.

**Solvency by construction.** Each policy locks `covered × max_loss` when sold, and sales stop when `locked` would exceed capital. Config validation guarantees a premium can never exceed its exposure, so refunds are always covered. A randomized test checks `capital ≥ locked`, `token balance ≥ capital` and `locked = Σ active exposure` after every step of 720 random actions.

### Stellar features used
- **Soroban smart contracts** (soroban-sdk 30, Protocol 30): constructors, `#[contractevent]` events, typed errors, TTL management, in-place `upgrade`.
- **SEP-40 oracle interface**: the guard reads [Reflector](https://reflector.network) (testnet and mainnet) and [RedStone](https://www.redstone.finance) (mainnet) through the same interface, with nothing oracle-specific.
- **Stellar Asset Contracts**: the collateral is a classic asset used through its SAC, and the test faucet holds the SAC admin (mint) right.
- **Stellar JS SDK 17.4**: `contract.Client` built from on-chain specs, so there's no codegen. Also used for simulation-only reads of mainnet oracles from the browser.
- **Stellar Wallets Kit**: Albedo (tested end to end on testnet), xBull, Lobstr and the kit's other wallets, plus a testnet demo wallet for judges.

---

## What's real and what's scripted

No stablecoin is actually depegging on testnet, so the demo has to fake **one thing**, and it is labelled everywhere.

| Component | Real or scripted |
|---|---|
| `cover_pool`, `peg_oracle`, `test_faucet` contracts | **Real**, the same code that would go to mainnet |
| Reflector testnet USDC feed (source 1 of 3) | **Real** oracle, read live |
| Mainnet USDC panel in the app (Reflector + RedStone) | **Real** mainnet oracles, read live (simulation only) |
| Sources 2 and 3 (`scenario_feed`) | **Scripted**: prices set by hand so a crash can be replayed. Their contract metadata says "SCRIPTED… Not a real oracle", and the app badges them |
| Collateral TUSDC | **Test token** issued by the demo, because Circle's testnet faucet can't be scripted (captcha) |
| Timings | Shortened: demo window 2 min, app window 10 min. Production would use hours |

The pool only knows the SEP-40 interface. Swapping the scripted feeds for real ones is a config change (`add_source`), not a code change.

---

## How to run

**Requirements:** Node **22.12+**. Rust and the Stellar CLI are needed only to rebuild or test the contracts; compiled wasm is in [`wasm/`](wasm/).

**Environment variables:** none. The scripts create their own testnet accounts, fund them through Friendbot, and keep the keys in the git-ignored `.demo/accounts.json`. Nothing needs a secret or an API key.

```bash
npm install
```

### 1. One-command demo (testnet, ~8 minutes)
```bash
npm run demo
```
It creates and Friendbot-funds four testnet accounts (saved in `.demo/accounts.json`, git-ignored). It deploys a test token, two scripted feeds, a price guard (real Reflector + 2 scripted, 2-of-3) and a pool, then plays:

1. An LP deposits 100,000; a buyer covers 20,000 for 7 days.
2. **Act 1:** one feed alone crashes to $0.80. The guard sees 1 of 3 below, and the pool stays **Normal**.
3. A second policy is bought just before the crash.
4. **Act 2:** both scripted feeds follow a depeg path, and the pool goes Watch → **Triggered**.
5. One keeper transaction settles both: policy 1 **Paid**, policy 2 **Refunded**.
6. The LP withdraws the rest; the numbers reconcile to the cent.

Contract IDs and every transaction link go to `deployments/demo-latest.json`.

### 2. The web app
```bash
npm run app          # http://localhost:5173
```
Click **Try with a demo wallet** (a testnet key kept in your browser), then **Get test USDC**, then buy cover, underwrite, and open the **Oracle inspector**. A real wallet works too, through **Connect wallet**: tested end to end with Albedo on testnet. A new account clicks **Add TUSDC trustline**, then **Get test USDC** (one signature per click, so popup wallets aren't blocked). The app points at the long-lived contracts in [`deployments/app.json`](deployments/app.json), plus the latest demo run as a finished market.

`npm run app:build` writes a static site to `dist/` (relative paths, ready for GitHub Pages; see `.github/workflows/pages.yml`).

### 3. Keeper and crash replay
```bash
npm run keeper                   # observe() every interval + settle what it can (latest demo pool)
npm run keeper -- <POOL_ID>      # any pool; add --once for a single round
npm run replay -- rogue          # one scripted feed alone to $0.80 (the guard must ignore it)
npm run replay -- crash 3        # both scripted feeds to step 3 of the depeg path
npm run replay -- reset          # both back to $1.00
```
Add `--app` to replay against the app's feeds, and `--market USDT` to pick a market there (default: USDC). **A triggered pool stays triggered**, so on the app pool, `reset --app` before its 10-minute window ends unless you mean to end it.

### 4. Contracts (optional: needs Rust + `wasm32v1-none` + Stellar CLI 30)
```bash
npm run test:contracts           # cargo test --lib: 33 tests
npm run build:contracts          # stellar contract build per package → wasm/
npm run deploy:app -- --force    # a new long-lived set for the app → deployments/app.json
npm run deploy:app -- --add-market USDT   # add a market (same collateral and faucet)
npm run upgrade:app              # upgrade the app's pools in place to wasm/cover_pool.wasm (admin only)
```
On Windows, set `CARGO_TARGET_DIR` to a short path (e.g. `C:/pegshield-target`) to avoid MAX_PATH errors. The debug test build needs about 3 GB of free disk; with less, linking can fail with a bare `linking with x86_64-w64-mingw32-gcc failed`.

---

## Deployed on testnet

**Reference demo run, 2026-12-20** ([`deployments/demo-2026-12-20.json`](deployments/demo-2026-12-20.json), log in [`docs/demo-run-2026-12-20.log`](docs/demo-run-2026-12-20.log))

| Contract | ID |
|---|---|
| Cover pool | [`CAJYJD3HQJU726NT5E2MQHE2ZSTSAXDDZXOJO3UYZ426WRXQWXPDVVQO`](https://stellar.expert/explorer/testnet/contract/CAJYJD3HQJU726NT5E2MQHE2ZSTSAXDDZXOJO3UYZ426WRXQWXPDVVQO) |
| Price guard | [`CAPJZIRC6ZTWZLB3EJEPJ4KERCUTIS325KAL7EXSWNJV2OLW5T2HRSDE`](https://stellar.expert/explorer/testnet/contract/CAPJZIRC6ZTWZLB3EJEPJ4KERCUTIS325KAL7EXSWNJV2OLW5T2HRSDE) |
| Reflector USDC (real) | [`CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63`](https://stellar.expert/explorer/testnet/contract/CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63) |
| Scripted feeds A / B | [`CCOTQG7I…FWVI4U2`](https://stellar.expert/explorer/testnet/contract/CCOTQG7ITLSVNEEZZ6ZMBGFTJDOODZLZXKJXO5FCMUL5K34OQFWVI4U2) / [`CB7GF6KQ…XA46VCDB`](https://stellar.expert/explorer/testnet/contract/CB7GF6KQ3MM77W2SA7Q77XZQVFNLCC55KFD3DXDXEBWJ456LXA46VCDB) |
| TUSDC (SAC) | [`CCXGFEA3XWDT3M6HSIDPDUQQ2JDLI2PMTNOFJFY4CVIGDB7JONZ4U4ST`](https://stellar.expert/explorer/testnet/contract/CCXGFEA3XWDT3M6HSIDPDUQQ2JDLI2PMTNOFJFY4CVIGDB7JONZ4U4ST) |

| Step | Transaction |
|---|---|
| Policy #1: 20,000 covered, premium 11.39 | [`c1c60ea1…`](https://stellar.expert/explorer/testnet/tx/c1c60ea123ba2c5e18beff8017c4ba6f6b197aa19e6d8b5e9804632993777329) |
| Rogue feed at $0.80 → pool stays Normal | [`d3836b44…`](https://stellar.expert/explorer/testnet/tx/d3836b448cf5b93771d582585b97f55c790eb5276d3a4fd86f54b1329927675d) |
| Policy #2 bought just before the crash | [`b8185dff…`](https://stellar.expert/explorer/testnet/tx/b8185dff5dec93b67e295cfddebe11e6b2812e31e8676ac96419e3ea3d4007d6) |
| Observation #1: 2 of 3 below → Watch | [`afe1e931…`](https://stellar.expert/explorer/testnet/tx/afe1e9311dd3ab6c868e27542a3fc62b3d76a75bd4f581bb47e56491c4ee3ae9) |
| Observation #4 → **Triggered**, settle price $0.9411 | [`41a43d7c…`](https://stellar.expert/explorer/testnet/tx/41a43d7c6145342e02eff724bb36d5957cb4597c6f247d7026efee1ceb457562) |
| Keeper `settle_many(1, 2)`: **Paid 1,177.50**, **Refunded 3.08** | [`58539ae5…`](https://stellar.expert/explorer/testnet/tx/58539ae5f1f32ea9e4804da829559fd183069accfee6603108333045316075a8) |
| LP withdraws 98,833.89 (= 100,000 + 14.47 premiums − 1,180.58) | [`7a6bdded…`](https://stellar.expert/explorer/testnet/tx/7a6bdded671b7f368a18f5480c27926e291e4c443bb903eaac809d896e5d96ce) |

**Long-lived app contracts** ([`deployments/app.json`](deployments/app.json)), both paying out in TUSDC from one faucet [`CCST5QKK…XOMXY2U`](https://stellar.expert/explorer/testnet/contract/CCST5QKKXNETR7F35BLHTH3TT3W42XGRALVAG2YA5RGI7CMD3XOMXY2U):

| Market | Pool | Price guard | Sources |
|---|---|---|---|
| USDC | [`CC65JCQN…EVHPPS3`](https://stellar.expert/explorer/testnet/contract/CC65JCQNCY6HA3UGGIUAUSGATI3BZKR2NMIOOQI2FL6GGYVYEEVHPPS3) | [`CDCGNW2H…YGPGLMJ`](https://stellar.expert/explorer/testnet/contract/CDCGNW2HO72JDBGN7KM3HRNEE3IHDB3QBV35N252K36HEY6LOYGPGLMJ) | Reflector `USDC` + 2 scripted |
| USDT | [`CCMN4K5E…WW4XA7B`](https://stellar.expert/explorer/testnet/contract/CCMN4K5E4TL7M5ASTLYSCWS6HDYEMIVE3RHKW56ELMQ3FADPSWW4XA7B) | [`CCEZIH6L…MOBUK4O`](https://stellar.expert/explorer/testnet/contract/CCEZIH6LUERH2AYM6TZNTEFVU4BE3EL4E5CZD2QJRB3KZKDHKMOBUK4O) | Reflector `USDT` + 2 scripted |

The USDC pool was upgraded in place on day 8 (withdrawal requests now expire) with its state kept: [`4e0ce5fc…`](https://stellar.expert/explorer/testnet/tx/4e0ce5fcca7377445e4b92f30be20ec26e0a4a62c25397e0696d786a99dea086). A second full demo run on that code gave the same numbers: [`docs/demo-run-2026-12-20-day8.log`](docs/demo-run-2026-12-20-day8.log).

Earlier milestones (day 1 guard and day 2 pool cycle) are recorded in [`deployments/testnet.json`](deployments/testnet.json).

---

## Repository layout

```
contracts/
  cover_pool/      the market: LP shares, pricing, policies, Normal/Watch/Triggered, settlement (16 tests)
  peg_oracle/      the price guard: k-of-n fresh SEP-40 sources below a strike (10 tests)
  scenario_feed/   SCRIPTED SEP-40 feed for testnet demos (6 tests)
  test_faucet/     testnet faucet holding the test token's mint right (1 test)
crates/sep40/      shared SEP-40 types/client + the guard interface the pool calls
scripts/           demo, keeper, replay, deploy-app, upgrade-app, build-contracts (Node + JS SDK only)
app/               React 19 + Vite app
deployments/       contract IDs and transaction hashes (JSON)
wasm/              compiled contracts used by the scripts
docs/              day-by-day build notes, run logs, and the submission kit
```

## Security notes and limitations

This is a hackathon build on testnet. **It is not audited and must not hold real money.**

- **Admin powers.** The admin can `upgrade` the contract code and `set_admin` (both admins sign), and nothing else: there is no function to move funds, change the config, or settle policies. Upgradeability is still a trust assumption, and a mainnet version would put upgrades behind a timelock or governance.
- **Oracle risk is reduced, not removed.** k-of-n agreement, per-source freshness, a time window with a minimum observation count, and settlement on the window average defend against a single bad or stale feed. They don't defend against a majority of sources being wrong together.
- **Settlement price.** Payouts use the *average* price over the watch window, not the worst one. That's intended (it pays for the depeg that lasted), but it pays less than the final low in a falling market. In the reference run the last reading was $0.9265 and the settle price $0.9411.
- **A pool triggers once.** After a trigger, the pool is final: it pays claims and lets LPs exit, but doesn't re-arm. A new pool is deployed for the next period.
- **LP risk is shared.** All LPs share payouts pro rata. The 30% `max_loss` cap and capacity limits bound the worst case: no LP can lose more than locked exposure allows.
- **Keepers are needed for liveness, not for safety.** If nobody calls `observe`, no trigger happens; a stalled keeper delays payouts but can't misdirect them. Anyone can run `npm run keeper`.
- **Scope.** Two markets (USDC, USDT) are deployed on testnet; both read the real Reflector testnet price for their coin. USDe and PYUSD have only one mainnet oracle each (RedStone), so they'd need a second source before they meet a 2-of-n rule. No claim deadline: settled policies free capital, and unsettled expired ones are closed by the keeper.
- **Wallets.** Albedo was tested end to end on testnet with a new and an existing account: connect, trustline, faucet, buy, deposit, withdrawal request and withdraw, keeper step, disconnect. The Varial extension was not detected in testing, so extension wallets are untested.
- **Testnet resets.** If Stellar testnet is reset, run `npm run deploy:app -- --force` and `npm run demo` to redeploy. The app reads whatever `deployments/app.json` says.
- **Checks done.** 33 unit tests, including a randomized solvency test and an end-to-end test that runs the real guard against three feeds. Release builds use `overflow-checks = true`, every call that spends or withdraws a user's funds uses `require_auth` (`observe` and `settle` are open to anyone by design: they can only advance the state machine or pay policy owners), and storage TTLs are extended on write.

## Related work

Oracle-guard projects on Stellar already exist, such as [stellar-triguard](https://github.com/eogrdmin-ops/stellar-triguard) and [CrossCheck](https://github.com/0xaje/CrossCheck). PegShield's guard was written from scratch during the hackathon, and its novelty is the **cover market built on top**: priced premiums, collateralized policies, LP shares and automatic settlement.

## License

MIT, see [LICENSE](LICENSE).
