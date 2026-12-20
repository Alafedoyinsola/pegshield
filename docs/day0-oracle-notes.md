# Day 0: oracle and tooling notes (2026-12-20)

All values below were read by simulating contract calls with Stellar CLI 30.0.1 (`stellar contract invoke --send=no`), which costs no fees. The chain time when read was about `1797783100`.

## Toolchain
- Stellar CLI **30.0.1**, the official Windows binary from the [v30.0.1 release](https://github.com/stellar/stellar-cli/releases/tag/v30.0.1), installed to `~/bin/stellar.exe`.
- Rust: rustup with the `x86_64-pc-windows-gnu` host (no MSVC build tools on this machine) and the `wasm32v1-none` target.
- Verified end to end: `stellar contract init` → `stellar contract build` (wasm OK) → `cargo test` (pass). The first `cargo test` takes about 10 minutes because it compiles the SDK test utilities; later runs are fast.
- **The `stellar contract init` template pins `soroban-sdk = "29"`.** Change it to `"30.0.0"`, the version the hackathon names. crates.io also has 30.1.0, released 2026-12-18.
- Shell setup: `export PATH="$HOME/bin:$HOME/.cargo/bin:$PATH"` in Git Bash. For PowerShell, add `%USERPROFILE%\.cargo\bin`; rustup already did this for new terminals.
- Testnet identities, each funded by Friendbot with 10,000 XLM: `pegshield-deployer`, `pegshield-lp`, `pegshield-buyer`, `pegshield-keeper` (stored in `~/.config/stellar/identity/`).
- Mainnet read-only network alias `mainnet-ro` points at `https://mainnet.sorobanrpc.com`. These also responded as healthy: `https://soroban-rpc.mainnet.stellar.gateway.fm` and `https://rpc.lightsail.network`.
- A simulation needs a source account that exists on mainnet. Any funded G-address works; nothing is signed.

## Reflector (SEP-40, 14 decimals, resolution 300 s, base `Other("USD")`)
| Network | Feed | Contract | Stablecoin keys |
|---|---|---|---|
| testnet | External CEX/DEX | `CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63` | `Other("USDT")`, `Other("USDC")`, `Other("EURC")` live; `Other("DAI")` returns null |
| testnet | Forex | `CCSSOHTBL3LEWUCBBEB5NJFC2OKFRC74OWEIJIZLRJBGAAU4VMU5NV4W` | `Other("EUR")`, needed for the EURC peg (EURC/USD ÷ EUR/USD) |
| testnet | Stellar DEX | `CAVLP5DH2GJPZMVO7IJY4CVOD5MWEFTJFVPD2YY2FQXOQHRGHK4D6HLP` | `Stellar(addr)` keys; base is a token contract, not USD |
| mainnet | External CEX/DEX | `CAFJZQWSED6YAWZU3GWRTOCNPPCGBN32L7QV43XX5LZLFTK6JLN34DLN` | `USDT`, `USDC`, `EURC` live; **no USDE, no PYUSD** |

Sample testnet readings: USDT 0.99926, USDC 0.99990, EURC 1.06634 (in USD), all at most 300 s old.
Quirk: on testnet, `prices(asset, 5)` returned **6** records. Don't rely on the count.

## RedStone mainnet SEP-40 (`CBMGLKUQZVSAIL5CPDDAWSUY7MAKXISHMOZEVLMBUWBMFGHRJSR4WYRF`)
8 decimals, resolution **43200 s**, base `Other("USD")`. It is push-based: it updates when the price moves or on a heartbeat, so readings can be hours old and still valid. Keys are `Stellar(token contract address)`:

| Coin | Token contract (mainnet) | Price | Age when read |
|---|---|---|---|
| USDC | `CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75` | 0.99982 | ~3 min |
| USDT0 | `CBSJZEIO5C7KC2SF3MKSNXXJSW5G3VTNBX4ATMKUI3B2MR4JKM4R26YF` | 0.99912 | ~4.5 h |
| USDe | `CCNOV6XVI2O5BSTA3232GIRUQULDEBV7IWGKM6QKI6II5OIIQTU24JJN` | 0.99990 | ~8.5 h |
| PYUSD | `CCCRWH6Q3FNP3I2I57BDLM5AFAT7O6OF6GKQOC6SSJNDAVRZ57SPHGU2` | 0.99955 | ~7.4 h |
| EURC | `CDTKPWPLOURQA2SGTKTUQOWRCBZEORB4BWBOMJ3D3ZTQQSGE5F6JBQLV` | 1.06639 | ~11 h |

The CLI prints "cannot print result … Missing Entry Sep40PriceData" because the contract has no published spec. The values in that message are correct. The JS SDK will decode the map without trouble.

## Design changes these findings force
1. **Freshness limit per source, not global.** Reflector: about 900 s. RedStone: 43200 s plus a margin (about 46800 s). A single 10-minute rule would reject every healthy RedStone reading.
2. **Trigger rule: "k of n below strike" instead of "median + spread guard".** With a spread guard, one lagging oracle would *block* a real payout. The new rule:
   - Each observation counts fresh sources reporting below strike. It counts as a depeg observation only if **at least k (= 2)** agree.
   - One compromised oracle can't trigger a payout, and with n ≥ 3 one stale oracle can't block one.
   - The settlement price is the median of the below-strike readings over the window.
3. **Which coins have two independent sources on mainnet today:**
   - USDC (Reflector + RedStone): yes.
   - USDT/USDT0 (Reflector `USDT` + RedStone `USDT0`): yes. They price the same dollar token from different venues; state this in the README.
   - EURC: yes, but it needs the EUR/USD conversion.
   - USDe and PYUSD: only RedStone, so they need a third adapter (Chainlink `latest_round` or Pyth) to be coverable. **v1 markets: USDC and USDT0.** USDe goes to stretch goals with a "single oracle — not coverable yet" badge in the UI. That honesty works in the project's favour with judges.
4. **Testnet demo sources for a USDC pool:** real Reflector testnet `Other("USDC")` plus scenario feeds A and B, with k = 2. During the crash replay, A and B fall while the real Reflector stays at $1. Two of three agree, so the pool triggers. This shows the k-of-n rule working with real data in the loop.
5. **Collateral on testnet:** Circle's testnet faucet is a captcha web page, so it can't be scripted. `npm run demo` issues its own `tUSDC` (classic asset + its Stellar Asset Contract) and the README says so. The app can still accept Circle testnet USDC (`USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`) if a user has some.
