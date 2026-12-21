# Submission kit

Three things for the last days before the deadline (2026-12-29 21:00 UTC+1; aim for midday):

1. a real-wallet test you run yourself,
2. a 2-minute video script (the video is optional),
3. draft text for the DoraHacks fields.

## Requirements check (from the hackathon page, read 2026-12-20)

| Requirement | Where it's met |
|---|---|
| Public repo with full source and a clear README (what it does, who it's for, how to run it) | [README](../README.md): "The problem", "Who it's for", "How to run" |
| Say what is unfinished or mocked | README "What's real and what's scripted" and "Security notes and limitations" |
| Runs on Stellar; contract IDs or tx hashes to verify | README "Deployed on testnet". On 2026-12-20, every linked tx and contract was checked against the testnet RPC. |
| Setup steps, env vars (no secrets), one command to start the demo | README "How to run" and [AGENTS.md](../AGENTS.md). `npm run demo` needs no env vars or keys. A live link is also given. |
| Only work done during the hackathon is scored | First commit on 2026-12-20; submissions opened 2026-12-14 |
| Demo video | Optional; script below |

Judging weights: Working product 30, Innovation 25, Market fit 25, Code quality 20. "Anything the judges can't confirm counts as not done."

## Final steps on submission day (you do these; nothing here submits for you)

1. Open the live app and confirm both pools load and show "Normal". If testnet was reset, run `npm run deploy:app -- --force` and `npm run demo`, then commit and push.
2. Optional: run section 1 below and upload the video (YouTube unlisted or Loom).
3. On DoraHacks, click **Submit Build**. Use the repo link, the live app link and the text in section 3. Add the video link if you made one.
4. Check that the submitted BUIDL page shows the repo link before the deadline: **2026-12-29 21:00 UTC+1**.

Links used below:

- Live app: https://alafedoyinsola.github.io/pegshield/
- Repo: https://github.com/Alafedoyinsola/pegshield
- Reference demo run: [demo-run-2026-12-20.log](demo-run-2026-12-20.log)

---

## 1. Real-wallet test (Varial, formerly Freighter, on testnet)

The demo wallet path is tested end to end. Signing through a real wallet extension is not, because it needs your browser. It takes about 10 minutes. Use a **fresh testnet account**, never one that holds anything real.

| # | Do | Expect |
|---|---|---|
| 1 | Install Varial (the wallet formerly called Freighter). In its settings, switch the network to **Testnet**. Create or import a throwaway account. | The wallet shows "Testnet". |
| 2 | Open the live app and click **Connect wallet**, then pick Varial and approve. | The wallet box shows your address and a green badge with the wallet's name. A new account is funded with test XLM automatically (Friendbot), which takes a few seconds. |
| 3 | Click **Add TUSDC trustline**, then **Get test USDC**. | One wallet prompt per click (a real wallet signs each transaction from its own click, so popup wallets like Albedo aren't blocked). The balance shows 10,000 TUSDC. |
| 4 | Pick the **USDT** market. Under **Buy cover**, buy 1,000 for 7 days. | One prompt. The Activity panel shows a transaction link. **My policies** lists it with "starts in 5 min". |
| 5 | Under **Underwrite**, deposit 500. | One prompt. "Your position" shows about 500 TUSDC. |
| 6 | Click **Request withdrawal of all shares**. | One prompt and a 10-minute countdown. Once ready, you get a 10-minute window to withdraw; after that the request expires. |
| 7 | In the **Oracle inspector**, click **Run a keeper step**. | One prompt, then "observe → Normal" (or "too soon" if someone ran it in the last minute). |
| 8 | Click **Disconnect**, then reload. | The app shows the connect buttons again (a real wallet isn't reconnected silently). |
| 9 | Switch the wallet to **Mainnet**, reconnect and try step 4. | The error reads "Your wallet is on another network. Switch it to Testnet and try again." Nothing is sent. |

If a step fails, note the step number, the message in the Activity panel, and any red line in the browser console (F12 → Console). Bring those back here.

Optional: repeat steps 2–4 with another wallet the kit lists (xBull, Albedo, Lobstr…).

---

## 2. Video script (about 2 minutes)

Record the live app at 1280×800 or larger, with browser zoom at 100%. Keep a terminal ready with the reference demo log open. Narration is in quotes.

| Time | Screen | Say |
|---|---|---|
| 0:00–0:15 | Markets tab, top | "Stablecoins are a dollar promise. When the promise slips, as USDC did for two days in March 2023, holders have no way to hedge it on-chain. PegShield is depeg cover on Stellar." |
| 0:15–0:35 | The mainnet USDC panel | "These are real mainnet prices, read live from Reflector and RedStone through SEP-40. A mainnet PegShield would read exactly these oracles." |
| 0:35–0:55 | Pool cards, then Buy cover on USDT | "Each coin has a pool. Liquidity providers earn premiums. A buyer picks an amount and a duration; the premium rises as the pool fills. One signature and the cover is on-chain." |
| 0:55–1:20 | Inspector for USDC: the source table, then the verdict | "The pool never trusts a single oracle. A price guard needs at least two fresh sources below 97 cents, and the depeg has to last a whole watch window. A stale or broken feed is skipped, never trusted." |
| 1:20–1:45 | The demo market's timeline, then the terminal log | "Here is a full run on testnet. One rogue feed alone: nothing happens. Then two feeds crash, the watch confirms it, and the pool triggers. Anyone can settle: the paid policy got its payout and a late one got its premium back. Every line links to a real transaction." |
| 1:45–2:00 | README on GitHub, the test count | "Four Soroban contracts and 33 tests, including a randomized solvency test. Open source, MIT, live on testnet. PegShield: cover that pays when the peg breaks, with no claim form." |

Tips:
- Use the demo wallet for the recording, so there are no extension pop-ups.
- Don't trigger the live pools while recording. A trigger is permanent; the demo market already shows the full story.

---

## 3. DoraHacks submission text (paste it yourself)

Each block below is one field of the BUIDL form. Everything in it is checkable in the repo or on testnet. The last item under "Honest limits" records the real-wallet test of 2026-12-21 (section 1).

**BUIDL name**

```
PegShield
```

**Tagline / one-liner**

```
Stablecoin depeg cover on Stellar: pay a small premium, and if two independent oracles see the coin below $0.97 for a whole watch window, every active policy pays out automatically. No claim form, no committee.
```

**Tags**

```
DeFi, Stablecoins, Soroban, Rust, Oracles, Insurance
```

**Links**

```
GitHub:     https://github.com/Alafedoyinsola/pegshield
Live app:   https://alafedoyinsola.github.io/pegshield/
Demo video: https://github.com/Alafedoyinsola/pegshield/blob/main/docs/pegshield-demo.mp4
```

**Description** (Markdown)

```markdown
## The problem
In 2026 Stellar gained new dollars (USDT0, USDe, MGUSD, YLDS) alongside USDC, EURC and PYUSD. On mainnet the RedStone oracle already prices USDC, PYUSD, USDT0 and USDe as Stellar tokens. Everyone holding them carries depeg risk: treasuries, payments apps, Blend lenders, remittance users. Today there is no on-chain way to hedge that risk on Stellar.

## What PegShield does
PegShield is a cover market for stablecoin depegs, built from scratch on Soroban during the hackathon.

- **Buyers** cover an amount for a duration. The premium follows pool utilization on a kinked curve: 2% a year when the pool is empty, 15% at 80% use, up to 50%.
- **Liquidity providers** deposit into a pool per coin and earn the premiums. A withdrawal is a request, a cooldown, then a short window to use it. Withdrawals are frozen while a possible depeg is being watched, so no one can leave the moment trouble starts.
- **A price guard** reads several SEP-40 oracles and only reports a depeg when at least 2 fresh sources are below $0.97. A stale, missing or failing source is skipped, never trusted.
- **Triggering takes time.** The depeg must last a whole watch window with a minimum number of observations. Payouts use the window's average price, so one bad print can't set them.
- **Settlement is permissionless.** Anyone can settle; money only ever goes to the policy owner. Policies that hadn't started yet get their premium back.
- **Solvent by construction.** Every policy locks its maximum payout (capped at 30% of the amount covered), and a randomized test checks the solvency invariants after every step.

## Who it's for
- Stablecoin holders who want a fixed-cost hedge.
- LPs who want yield for a risk they can price.
- Protocols (lending markets, wallets) that could bundle cover through the same contract calls.

## What's live on testnet
- **USDC and USDT pools.** Each one's guard reads the real Reflector testnet price for its coin, plus two scripted feeds so a depeg can be replayed on demand.
- **The web app.** It shows live mainnet USDC prices from Reflector and RedStone, a demo wallet (no install), a test-USDC faucet, buy and underwrite flows, and an oracle inspector with each pool's on-chain event timeline.
- **A reference run.** `npm run demo` deploys fresh contracts and plays out a full depeg:
  - a rogue feed alone is ignored;
  - two feeds crash and the pool triggers;
  - one policy is paid 1,177.50 and a late one is refunded 3.08;
  - the LP withdraws the rest to the cent.
  Every step links to its testnet transaction. Contract IDs and hashes are in the README.

## Try it in two minutes
- **Live app:** click *Try with a demo wallet*, then *Get test USDC*, then buy cover or open the Oracle inspector.
- **From the repo:** `npm install && npm run demo`. It needs only Node 22.12+: no Rust, no wallet, no environment variables.

## Stellar tech
- Soroban (Rust, soroban-sdk 30): constructors, typed errors, contract events, TTL management, in-place upgrades. The live USDC pool was upgraded with its state kept.
- SEP-40 price oracles (Reflector on testnet; Reflector and RedStone read live on mainnet).
- SEP-41 tokens via Stellar Asset Contracts.
- Stellar Wallets Kit (Varial, formerly Freighter; xBull; Lobstr…) and the JS SDK with on-chain contract specs.
- GitHub Actions deploy the app to GitHub Pages.

## Code quality
- 4 contracts and 33 unit tests: a randomized solvency test, plus an end-to-end test of the real guard against three feeds.
- Overflow checks are on in release builds. Every call that spends or withdraws a user's funds needs that user's signature. `observe` and `settle` are open to anyone by design, because they can only move the state machine forward or pay policy owners.
- AGENTS.md lists the invariants and the verification commands. The day-by-day build notes are in `docs/`.

## Honest limits
- Testnet only, and not audited.
- Two of the three sources per market are scripted, to replay a depeg. They are labeled in the app and in their contract metadata.
- The keeper is a script (or a button in the app), not a hosted service. Keepers are needed for liveness, not for safety.
- A pool triggers once and then only pays out and lets LPs exit; a new pool covers the next period.
- The admin can upgrade code and hand over the role, but has no function that moves funds or changes the config. A mainnet version would put upgrades behind a timelock.
- Tested end to end with the Albedo web wallet on testnet. The Varial extension was not detected in testing, so extension wallets are untested.

## What's next
- Mainnet pools reading Reflector and RedStone together.
- A hosted keeper.
- Rolling pool periods.
- Cover for USDT0 and USDe once each has two independent oracles.
```
