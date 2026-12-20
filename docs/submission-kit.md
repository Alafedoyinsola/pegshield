# Submission kit

Three things for the last days before the deadline (2026-12-29 21:00 UTC+1; aim for midday):

1. a real-wallet test you run yourself,
2. a 2-minute video script,
3. draft text for the DoraHacks fields.

Links used below:

- Live app: https://alafedoyinsola.github.io/pegshield/
- Repo: https://github.com/Alafedoyinsola/pegshield
- Reference demo run: [demo-run-2026-12-20.log](demo-run-2026-12-20.log)

---

## 1. Real-wallet test (Freighter, testnet)

The demo wallet path is tested end to end. Signing through a real wallet extension is not, because it needs your browser. It takes about 10 minutes. Use a **fresh testnet account**, never one that holds anything real.

| # | Do | Expect |
|---|---|---|
| 1 | Install Freighter. In its settings, switch the network to **Testnet**. Create or import a throwaway account. | Freighter shows "Testnet". |
| 2 | Open the live app and click **Connect wallet**, then pick Freighter and approve. | The wallet box shows your address and a green "Freighter" badge. A new account is funded with test XLM automatically (Friendbot), which takes a few seconds. |
| 3 | Click **Get test USDC**. | Two Freighter prompts: first the TUSDC trustline, then the faucet `drip`. The balance shows 10,000 TUSDC. |
| 4 | Pick the **USDT** market. Under **Buy cover**, buy 1,000 for 7 days. | One prompt. The Activity panel shows a transaction link. **My policies** lists it with "starts in 5 min". |
| 5 | Under **Underwrite**, deposit 500. | One prompt. "Your position" shows about 500 TUSDC. |
| 6 | Click **Request withdrawal of all shares**. | One prompt and a 10-minute countdown. Once ready, you get a 10-minute window to withdraw; after that the request expires. |
| 7 | In the **Oracle inspector**, click **Run a keeper step**. | One prompt, then "observe → Normal" (or "too soon" if someone ran it in the last minute). |
| 8 | Click **Disconnect**, then reload. | The app shows the connect buttons again (a real wallet isn't reconnected silently). |
| 9 | Switch Freighter to **Mainnet**, reconnect and try step 4. | The error reads "Your wallet is on another network. Switch it to Testnet and try again." Nothing is sent. |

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

## 3. DoraHacks fields (drafts; paste them yourself)

**Name:** PegShield

**One-liner:** Stablecoin depeg cover on Stellar: pay a small premium, and if two independent oracles see the coin below $0.97 for a whole watch window, every active policy pays out automatically.

**Description:**

> Stablecoins are one of Stellar's main uses, and their holders have no on-chain way to hedge a depeg. PegShield is a cover market for exactly that risk.
>
> - **Buyers** pay a premium priced by pool utilization (a kinked rate curve) for cover on an amount and a duration.
> - **Liquidity providers** deposit collateral into per-coin pools and earn those premiums. Withdrawals have a cooldown and are blocked while a possible depeg is being watched, so nobody can exit the moment trouble starts.
> - **A price guard** reads several SEP-40 oracles (Reflector, RedStone-compatible). It only says "depegged" when at least two fresh sources agree. Stale or broken sources are skipped, never trusted.
> - **Triggering takes time:** the depeg must last a whole watch window with enough observations. The settlement price is the window's average, so a single bad print can't set it.
> - **Settlement is permissionless.** Anyone can settle, and money only ever goes to the policy owner. Policies that hadn't started are refunded.
>
> The pool is solvent by construction: every policy locks its maximum payout. A randomized test checks the solvency invariants after every step.

**What's live (testnet):**
- USDC and USDT pools, with the guard reading the real Reflector testnet oracle plus two scripted feeds.
- A faucet for test collateral.
- A full reference run (`npm run demo`) with every transaction linked.

The README lists the contract IDs and transaction hashes.

**Stellar tech:**
- Soroban (Rust, soroban-sdk 30): contract events, typed errors, constructors, TTL management, in-place upgrades.
- SEP-40 oracles; SEP-41 tokens via Stellar Asset Contracts.
- Stellar Wallets Kit; the JS SDK with on-chain contract specs.

**Links:** live app, repo, and the reference demo log, as listed above, plus the video once it's uploaded.

**Honest limits:**
- Testnet only and not audited.
- Two of the three sources per market are scripted, so a depeg can be shown on demand.
- The keeper is a script or a button, not a hosted service.
