# Day 2: cover pool (2026-12-20)

Days 2 and 3 of the plan were done together: the cover pool is complete, tested and has run a full cycle on testnet.

## Built: `contracts/cover_pool`
- **LP side:**
  - `deposit` mints shares pro rata to the pool's own `capital` accounting, not to its token balance, so a donation can't inflate the share price.
  - `request_withdraw`, then `withdraw` after `lp_cooldown`.
  - Withdrawals are blocked during `Watch`, and only `capital − locked` can leave.
- **Buyer side:**
  - `quote` and `buy`. Premium APR follows a kinked curve on utilization *after* the purchase: 2% → 15% at 80% → 50% at 100%.
  - Each policy locks `covered × max_loss` (30%) and starts after `activation_delay`.
- **Depeg detection, `observe()`:** anyone can call it, at most once per `observe_interval`. It calls the price guard's `check(strike, min_agree)` through a small shared interface (`pegshield_sep40::peg`), with no crate dependency.
  - Normal → Watch on the first depegged answer.
  - Watch → Triggered when the window has passed **and** there are enough observations. The settle price is the mean of `median_below` over the window.
  - Watch → Normal only if at least `min_agree` fresh oracles say the price is fine.
  - Too little data, or a failing guard, changes nothing.
- **Settlement, `settle(id)` / `settle_many(ids ≤ 25)`:** anyone can call these; money only ever goes to the policy owner.
  - Normal: expire after `end`.
  - Watch: expire only if the policy ended before the watch began.
  - Triggered: **Paid** if the cover was active when the depeg began (`covered × min(1 − settle, 30%)`); **Refunded** (premium back) if the cover hadn't started yet; otherwise **Expired**.
- **Admin** can only `upgrade` and `set_admin`. The admin can't change the config, move funds or settle policies.
- **Events:** `Deposited`, `WithdrawRequested`, `Withdrawn`, `CoverBought`, `WatchStarted`, `WatchObserved`, `WatchReset`, `ObservationSkipped`, `Triggered`, `PolicySettled`.
- **Config validation** includes `max_apr × max_duration ≤ max_loss × year`, so a premium can never exceed its exposure and refunds always stay covered.

## Tests: 31 pass (`cargo test --lib`: pool 15, guard 10, feed 6)
Pool tests cover:
- config validation and the APR curve
- proportional shares (a later LP gets fewer shares after premiums)
- the exact premium figure
- capacity limits, including the premium adding a little room
- the window needing both time and observation count
- recovery resetting the watch, while too little data or a broken guard doesn't
- payout, refund and expiry in one trigger
- the payout cap at a $0.40 price
- settlement rules during Watch
- `settle_many` skipping what it can't settle, and its batch cap
- the withdrawal cooldown, the locked-capital limit and the Watch block
- LPs earning premiums and bearing payouts
- **a randomized solvency test**: 6 seeds × 120 random actions. After every step, `capital ≥ locked`, the token balance is at least `capital`, and `locked` equals the sum of active exposures.
- **an end-to-end test** with the real `peg_oracle` and three `scenario_feed`s: two feeds crash to $0.92 while one stays at $1, the pool triggers, and the buyer receives exactly 8%.

## Live on testnet (full log: `docs/live-cycle-2026-12-20.log`; script: `scripts/dev/live-cycle.sh`)
Pool `CAYCPQKW…URYFH` with test collateral TUSDC (`CDFA47P4…E44BD`), reading the day-1 USDC price guard (real Reflector testnet USDC plus scripted feeds A and B).

| Step | Result |
|---|---|
| LP deposits 100,000 | 100,000 shares |
| Buyer covers 20,000 for 7 days | utilization 6%, APR 2.97%, premium 11.39 |
| Feeds A/B crash to $0.93/$0.92; real Reflector stays ≈ $1 | guard: `below 2 of 3, depegged`, median_below $0.925 |
| 4 observations over 315 s | Watch → **Triggered**, settle price $0.925 |
| Keeper settles policy 1 | **Paid 1,500** (7.5% of 20,000) to the buyer |
| LP withdraws everything after the 180 s cooldown | **98,511.39** = 100,000 + 11.39 premium − 1,500 payout; the pool ends at capital 0, locked 0 |

This pool is now permanently `Triggered`. The one-command demo (day 4) deploys a fresh pool each run.

## Build changes
- The contract crates are now `crate-type = ["lib"]` only. This fixes the Windows/GNU linker failure for tests that link one contract crate into another, which the pool's end-to-end test does.
- Because of that, plain `stellar contract build` finds nothing to build. **Use `node scripts/build-contracts.mjs`**: it runs `stellar contract build --package <name>` for each contract and copies the wasm to `wasm/`.
- `test_snapshots/` (SDK test output) is git-ignored.
- `Position` has flat fields (`requested_shares`, `ready_at`) because `#[contracttype]` can't hold an `Option` of another custom struct.

## Open items for later days
- Keeper script (day 4): call `observe` every interval and `settle_many` after a trigger. It must also expire ended policies, because `locked` only drops when a policy is settled.
- The one-command demo should mint its own TUSDC and use fresh pools and feeds.
- A crash replay should also show a guard-protection case: one feed alone crashing → no trigger.
