# Day 1: scenario feed + price guard (2026-12-20)

## Built
- `crates/sep40`: SEP-40 types (`Asset`, `PriceData`) and `Sep40Client`. These match the on-chain encoding of Reflector and RedStone.
- `contracts/scenario_feed`: an admin-set SEP-40 feed for testnet demos, 14 decimals like Reflector, keeping 32 records of history. The contract metadata says "SCRIPTED … testnet demos only".
- `contracts/peg_oracle`, the price guard:
  - per-source `max_age`
  - checks each feed quotes in USD and caches its decimals
  - prices normalized to micro-USD
  - `try_lastprice`, so a broken feed is reported `Failed` and skipped
  - the depeg rule is k-of-n (`check(strike, min_agree)` returns `PegCheck { fresh, below, depegged, median, median_below, timestamp }`)
  - `readings()` for the UI
  - admin functions: add/remove source, `set_admin` (both admins sign), `upgrade`

## Tests: 16 pass (`cargo test --lib`)
- **Price guard (10):**
  - normalizing 14, 8 and 2 decimals, and catching overflow
  - add-source validation: non-USD base, decimals > 18, bad max_age, duplicates, the 5-source cap, removal
  - freshness per source: an 8-hour-old reading is stale for Reflector but fresh for RedStone
  - the freshness boundary at exactly 900 s and at 901 s
  - 2 of 3 below strike → depeg; recovery clears it
  - one rogue feed can't trigger
  - one dead (panicking) feed can't block a real depeg
  - missing, future-dated and negative readings are skipped
  - bad check parameters are rejected
  - admin authorization is required
- **Scenario feed (6):** SEP-40 metadata, empty asset, set/read/history order, the history cap, bad input, admin authorization.

## Live on testnet (see `deployments/testnet.json`)
The price guard for USDC reads three sources: the **real Reflector testnet USDC feed** plus scenario feeds A and B, each with a 900 s limit.

| Step | `check(0.97, 2)` result |
|---|---|
| All at about $1 (Reflector 0.999843) | `below 0, depegged false, fresh 3` |
| Feed A → $0.95 | `below 1, depegged false`: one source alone can't trigger |
| Feed B → $0.94 | `below 2, depegged true, median_below 0.945`, with the real Reflector still at $1 |
| Both reset to $1 | `below 0, depegged false` |

## Windows build gotchas (put these in the README's "How to run")
1. **Path length:** the project lives in a very long folder, so the Rust build hit Windows' 260-character limit. Use a short build folder:
   `CARGO_TARGET_DIR=C:/Users/user/.pegshield-target`. This isn't needed on macOS, Linux or short Windows paths.
2. **GNU toolchain linker limit:** when one contract crate depends on another in tests, the dependency's native `cdylib` gets linked with the SDK's test tools and fails with `export ordinal too large`. `stellar contract build` already passes `--crate-type=cdylib` itself, so **day 2: drop `cdylib` from the `[lib] crate-type` lists**, then check that `stellar contract build` still finds the contracts. The cover pool's tests can then use `peg-oracle` as a normal dependency. Fallback: `contractimport!` of the built wasm.
3. `#[contracttype]` enums can't have a variant named `Error`, because it clashes with an associated type the macro generates. Hence `Status::Failed`.
4. `update_current_contract_wasm` is deprecated in SDK 30. Use `update_current_contract(ContractExecutable::Wasm(hash))`.

## Not done yet / for later
- EURC needs a EUR/USD source (Reflector forex) to compute its peg. That is out of scope until a stretch day.
- Events aren't emitted by the price guard (it's read-only). The cover pool will emit state-change events.
