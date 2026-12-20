# Day 7: README, AGENTS.md, hosting prep, clean-copy test (2026-12-20)

## Added
- **`README.md`**:
  - pitch, problem and users, and a mermaid diagram of how it works
  - Stellar features used, and a **"What's real and what's scripted"** table
  - How to run (demo, app, keeper/replay, contracts)
  - testnet contract IDs and the reference run's transaction hashes
  - repo layout, security notes and limitations, and related work (triguard, CrossCheck)
- **`AGENTS.md`**:
  - quick and full verification commands, with the expected test counts
  - a map of the layout
  - the six invariants any change must keep
  - conventions (units, error numbers, lib-only crates), gotchas, and out-of-scope items
- **`deployments/demo-2026-12-20.json`**: a frozen copy of the reference demo run that the README cites (`demo-latest.json` changes every run).
- **`.github/workflows/pages.yml`**: `npm ci` → `npm run app:build` → GitHub Pages on push to `main`. One-time setting: *Settings → Pages → Source: GitHub Actions*.
- **`LICENSE`** (MIT) and `"license": "MIT"` in package.json. Change it if you prefer another license.
- `.gitignore` now also ignores `.claude/`.

## Pitch fact check
The plan's pitch line ("four new dollars in 2026") wasn't verified, so the README says only what day 0 confirmed: RedStone prices USDC, PYUSD, USDT0 and USDe as Stellar tokens on mainnet.

## Clean-copy test ("a stranger could run it from the README")
The 61 files git would commit (`git ls-files --others --exclude-standard`) were copied into an empty folder, then the README was followed:
- No `.demo/` keys and no secret keys (`S…` seeds) in the set.
- `npm run app:build`: OK.
- `npm run demo`: OK, with **new accounts created from nothing**. Same result as the reference run: Paid 1,177.50, Refunded 3.08, LP out with 98,833.89; pool `CDXOM4TH…KRVBNVDB`.

**Not verified:** a from-scratch `npm ci`, and `cargo test` in the clean copy. The first attempt failed with **ENOSPC: the C: drive had under 1 GB free**. The copy then reused the existing `node_modules` through a junction. The contracts didn't change today, and all 32 tests passed in the main folder earlier today. The Pages workflow will run a real `npm ci` on the first push.

## Still open
- Create the public GitHub repo and push (needs your OK); turn on Pages.
- Test signing with a real wallet (Freighter on testnet).
- Day 8 buffer: stretch items or a 2-minute video.
