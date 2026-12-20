# Day 4: scripts and the one-command demo (2026-12-20)

Day 3's contract work was finished on day 2, so day 4 started on the same date.

## What's new
- `package.json` (Node ≥ 22.12, `@stellar/stellar-sdk` 17.4.0 pinned). Scripts: `demo`, `keeper`, `replay`, `build:contracts`, `test:contracts`.
- **`scripts/lib/stellar.mjs`**: testnet helpers using only the JS SDK, so **the demo needs no Stellar CLI and no Rust**:
  - Accounts: named keypairs are saved in `.demo/accounts.json` (git-ignored) and funded through Friendbot if needed.
  - `uploadWasm`: skips the upload when the same hash is already on-chain.
  - `deploy`: `contract.Client.deploy` with the constructor arguments.
  - `client(wasm, id, signer)`: `view` simulates; `call` signs and sends. A call that writes nothing comes back from simulation with no hash (the SDK refuses to send it).
  - Test collateral: a classic asset plus its SAC, `trust`, SAC `mint` and `balance`.
  - Retries on transient RPC errors.
- **`scripts/demo.mjs`**, `npm run demo`, about 8 minutes:
  1. Deploys fresh contracts from `wasm/`: TUSDC, scripted feeds A and B, a price guard (real Reflector testnet USDC plus A and B, 2 of 3) and a pool.
  2. LP deposits; the buyer buys cover.
  3. **Act 1:** feed A alone drops to $0.80; the guard sees 1/3 and the pool stays Normal.
  4. A second policy is bought just before the crash.
  5. **Act 2:** both feeds follow the depeg path → Watch → Triggered.
  6. The keeper settles both policies: #1 Paid, #2 Refunded.
  7. The LP withdraws the rest.

  Prints an explorer link for every transaction and writes `deployments/demo-latest.json`. Demo timings: observe every 30 s, 120 s window, 3 observations, 60 s activation and cooldown.
- **`scripts/keeper.mjs`**, `npm run keeper [-- POOL_ID] [--once]`: calls `observe` every interval. It then calls `settle_many` in batches of 25 on every Active policy: all of them after a trigger, otherwise only ended ones, which frees LP capital.
- **`scripts/replay.mjs`**, `npm run replay -- rogue | crash [step] | reset`: drives the scripted feeds of the latest demo deployment.

## Demo run (log: `docs/demo-run-2026-12-20.log`)
Pool `CAJYJD3HQJU726NT5E2MQHE2ZSTSAXDDZXOJO3UYZ426WRXQWXPDVVQO`, guard `CAPJZIRC6ZTWZLB3EJEPJ4KERCUTIS325KAL7EXSWNJV2OLW5T2HRSDE`, TUSDC `CCXGFEA3XWDT3M6HSIDPDUQQ2JDLI2PMTNOFJFY4CVIGDB7JONZ4U4ST`. All IDs and links are in `deployments/demo-latest.json`.

| Step | Result |
|---|---|
| Rogue feed at $0.80 | guard 1/3 below → **Normal** (no false trigger) |
| Depeg path, 4 observations over ~140 s | Watch → **Triggered**, settle price $0.9411 (mean of $0.960, $0.944, $0.934, $0.9265) |
| `settle_many(1, 2)` by the keeper, one tx | #1 **Paid 1,177.50** (20,000 × 5.89%); #2 **Refunded 3.08** (cover hadn't started) |
| LP withdraws | **98,833.89** = 100,000 + 14.47 premiums − 1,177.50 payout − 3.08 refund; pool ends at 0/0 |

Ran end to end on the first try, in 8 min 10 s.

## Fixed
- After a trigger, `observe()` writes nothing, so the SDK treated it as a read and refused to send it (`NoSignatureNeededError`). The keeper then crashed on a triggered pool. `call` now returns the simulated result with no hash; found by running `npm run keeper -- --once` on the triggered demo pool.

## Design note for the README
The settle price is the **average over the watch window**, so it includes the early, milder readings: the final price was $0.9265, but the payout was at $0.9411. This is intended: one bad last reading can't inflate payouts, and buyers are paid for the depeg that lasted. The README should say this plainly. Production would use a longer window (hours).

## Next (days 5–6): frontend
Read `deployments/demo-latest.json` (or env) for contract IDs; the pool, policy and trigger views already return everything the UI needs.
