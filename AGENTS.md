# AGENTS.md

Guidance for AI coding agents (and people) working in this repository. The product overview is in [README.md](README.md).

## What this is
PegShield is a stablecoin depeg cover market on Stellar (Soroban). Four contracts, Node scripts that drive them on testnet, and a React app. Testnet only. Not audited.

## Quick verification (no Rust needed)
```bash
npm install
npm run demo                 # ~8 min on testnet; exits 0 and prints a link per transaction
npm run app:build            # builds the app into dist/
```
`npm run demo` succeeded if its output ends with `Done: every step above is a real testnet transaction` and shows policy #1 `Paid` and policy #2 `Refunded`. It writes `deployments/demo-latest.json`.

## Full verification (needs Rust)
- Toolchain: Rust stable with target `wasm32v1-none`, Stellar CLI 30.x, soroban-sdk 30.0.0 (pinned in `Cargo.toml`).
- `cargo test --lib` should give **33 passing tests**: cover_pool 16, peg_oracle 10, scenario_feed 6, test_faucet 1. The cover_pool suite takes about 20–50 s because of the randomized solvency test.
- `node scripts/build-contracts.mjs` builds each contract with `stellar contract build --package <name>` and copies the wasm into `wasm/`.

## Layout
| Path | What |
|---|---|
| `contracts/cover_pool` | The market. Read `src/lib.rs` top to bottom: config, state, LP functions, buy/quote, `observe` (state machine), `settle`, views, admin. |
| `contracts/peg_oracle` | Price guard: `check(strike, min_agree) -> PegCheck`, plus `readings()` for the inspector. |
| `contracts/scenario_feed` | **Scripted** SEP-40 feed (admin sets prices). Testnet demos only. |
| `contracts/test_faucet` | Holds the test token's SAC admin right; `drip(to)` once per cooldown. |
| `crates/sep40` | Shared SEP-40 types and client, and the `peg` module (the guard interface the pool calls). The pool does **not** depend on the `peg_oracle` crate. |
| `scripts/lib/stellar.mjs` | All chain helpers: accounts, upload, deploy, `client(wasm, id, signer)` with `view` (simulate) / `call` (sign + send). |
| `scripts/demo.mjs`, `keeper.mjs`, `replay.mjs`, `deploy-app.mjs`, `upgrade-app.mjs` | Entry points (see README "How to run"). |
| `app/src` | React app. `stellar.js` (chain access), `wallet.js` (demo wallet + Stellar Wallets Kit), `hooks.js`, `components/*`. |
| `deployments/*.json` | Source of truth for contract IDs. The app imports `app.json` and `demo-latest.json`; never hard-code IDs. |

## Invariants: keep these true
1. `pool.capital >= pool.locked` and the pool's token balance is at least `pool.capital`.
2. `pool.locked` equals the sum of `exposure` over Active policies. Every settle path must subtract that policy's exposure exactly once.
3. Money leaves the pool only to an LP (their own withdrawal) or to a policy's `owner` (payout or refund).
4. The admin has no function that moves funds or changes the config.
5. Triggered is final. The pool never goes back to Normal after a trigger.
6. Too little fresh data (fewer than `min_agree` fresh sources) must never start, advance or reset a watch.

`solvency_holds_under_random_sequences` in `contracts/cover_pool/src/test.rs` checks 1–2 after every random step. Extend its action set if you add an entry point that moves money.

## Conventions
- Amounts: collateral has 7 decimals (`1 TUSDC = 10_000_000`). Prices inside PegShield are **micro-USD** (`PRICE_SCALE = 1_000_000`). Rates are basis points.
- Contract errors are typed enums with stable numbers. The app maps them to messages in `app/src/stellar.js` (`explain`). Keep the numbers stable or update that map.
- Contracts are `crate-type = ["lib"]` only (a `cdylib` breaks linking contract crates into each other's tests on Windows/GNU). That's why plain `stellar contract build` builds nothing here: use `npm run build:contracts`.
- After changing a contract, rebuild the wasm. Scripts and the app use `wasm/` and on-chain specs, not the Rust source.
- Scripts use only `@stellar/stellar-sdk` (no CLI), so `npm run demo` works on a machine with only Node.

## Gotchas
- **Windows:** set `CARGO_TARGET_DIR` to a short path (e.g. `C:/pegshield-target`), or builds fail with MAX_PATH errors. Keep about 3 GB free: when the disk runs low, linking the test binaries fails with a bare `linking with x86_64-w64-mingw32-gcc failed` and no reason.
- **Testnet RPC `getEvents`** scans a limited ledger range per request and can return an empty page together with a cursor. Follow the cursor to the tip (see `poolEvents` in `app/src/stellar.js`).
- The JS SDK returns a contract error from simulation as an `Err` **value** (not a throw) and drops its number. `resultOf` in `scripts/lib/stellar.mjs` and `app/src/stellar.js` turns it back into a throw carrying `Error(Contract, #N)`. Always read results through `view`/`call`/`send`, never `tx.result` directly.
- A contract call that changes nothing (e.g. `observe()` on a triggered pool) comes back from simulation as a read, and the SDK refuses to send it. `client().call` and the app's `send` return `{ hash: null }` for this.
- `replay -- --app [--market USDT]` moves the **long-lived app pools'** feeds. A trigger there is permanent, so reset before its watch window ends unless that's the goal.
- Test keys live in `.demo/accounts.json` (git-ignored, testnet only). Never commit them.

## Out of scope / don't
- Don't point scripts at mainnet: every helper assumes testnet and Friendbot.
- Don't weaken the guard to make a demo trigger faster. Change the demo config timings in `scripts/demo.mjs` instead.
