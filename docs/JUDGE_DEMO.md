# MirrorMarkets — Judge Demo (10 steps, rewritten)

> **Status: UNVERIFIED — rewrite, not yet walked through.** This replaces the
> 2026-12-02 ~03:57 WAT version, which was verified **NOT executable end-to-end**
> (step 6 blocked on 0 SOL, step 8 blocked with no pending opportunity, step 9
> partial on wallet identity). Do not claim this demo runs until the
> verification record at the bottom is re-run live with a SOL-funded connected
> wallet and passes every step.
>
> **Hackathon:** Solana Perps and Prediction Markets (deadline Tue 8 Dec 2026, 22:00 WAT).
> **Product:** social prediction trading on the PREDICT pm-AMM, Solana Devnet only.
> **Tagline:** "Don't just predict. Follow the people who get it right."
>
> **What changed in this rewrite (vs the old 10-step doc):**
> - **Wallet connect is the primary path.** The judge connects their own wallet
>   (Phantom / Solflare / Backpack) and trades with it. The old doc's "switch to
>   Trader A" steps are gone: the WalletBar switcher gives fresh per-browser
>   keypairs, never the profiled Trader A/B addresses, so a trade made "as
>   Trader A" in the browser never attributed to the Trader A profile.
> - **The judge is the leader; the burner is the follower.** The copy loop is now
>   reproducible on demand: the judge's connected wallet makes the leader trade,
>   and the in-browser burner ("My burner wallet") copies it. Trader A
>   (`2TLJmckmT2m47mZXVSMMkGpEy1fxFrKCYuGPkNzF4C1E`) and Trader B
>   (`77ePZVv9oK3qwbBpzjRZPVCNXnbVRmhuEVjHZ8D2Wj6U`) appear as real, verified
>   profiles to discover and follow — not as wallets the judge signs with.
> - **Oracle settlement is in the demo.** The judge creates an oracle-settled
>   market at `/create-oracle` (wrapper program
>   `CiE1Htbx1CobxFiSH5u8NrEEc2mKN47oUgjokkXRo3gM`) and inspects two already
>   settled oracle markets. Old/creator-resolved markets stay creator-resolved.
> - **The copy step states its preconditions** instead of relying on luck: a
>   pending opportunity appears only when the follower's server settings existed
>   *before* the leader trade was recorded, and the trade was a buy in a
>   matching category.
>
> **The two wallets in this demo — write them down before you start:**
> - **J — the judge's connected wallet (LEADER).** Connected via the header
>   **Connect Wallet** button (BaseWalletMultiButton with custom labels — the adapter default reads "Select Wallet"; Phantom / Solflare explicit,
>   Backpack via Wallet Standard auto-detection). J signs the leader trade, the
>   SIWS sign-in for following, and the oracle-market creation. The app never
>   touches J's keys and never faucets J.
> - **F — "My burner wallet" (FOLLOWER).** Provisioned in the browser by
>   **Try Demo — get a test wallet**. F signs the copy trade. F gets 1,000 mUSDC
>   automatically from the PREDICT faucet; it gets **0 SOL** and cannot pay fees
>   until the judge funds it with devnet SOL (see "Before you start").
>
> **Never write "switch to Trader A/B" in this demo.** The WalletBar dropdown
> lists "Trader A — Established forecaster", "Trader B — Follower",
> "Trader C — Second trader · comparison" and "My burner wallet — Your own demo
> wallet", but those labels are display-only: selecting one provisions a fresh
> per-browser keypair under `mirror-demo-a/b/c` in localStorage. The fixed
> addresses in `src/lib/wallet/demo-wallets.ts` (`2TLJmckm…` for A,
> `77ePZVv9…` for B, `8uqtbGyS…` for C) are used for stats/display only.
> While an external wallet is connected the dropdown is replaced by
> "Connected wallet (Phantom)" and burner switching is disabled — switching back
> to a burner happens via **Disconnect** on the Connect button in the header.
> The **Try Demo** button is likewise disabled while an external wallet is
> connected ("Disconnect your connected wallet (top right) to use the demo
> wallet").
>
> **Before you start — fund BOTH wallets (faucet time excluded from the ~3 min
> demo clock):**
> 1. Click **Connect Wallet** (top right, next to "Devnet only — connect a Devnet
>    wallet"), pick Phantom or Solflare, and make sure the wallet is on **Devnet**.
>    The WalletBar shows "Connected wallet (Phantom)" and J's address, SOL and
>    mUSDC balances. Balances are read-only here — no faucet top-up for a
>    connected wallet.
> 2. Get devnet SOL for J's address (about 0.01 SOL covers trades; get **≥0.1 SOL**
>    if you will do the oracle-create step, which funds a PDA with 0.05 SOL):
>    https://faucet.solana.com or https://devnetfaucet.org. The trade panel
>    pre-flight refuses below 0.002 SOL, and a first trade in a fresh market also
>    needs ~0.004 SOL of ATA rent.
> 3. Get mUSDC for J. The app never faucets a connected wallet, so call the
>    PREDICT faucet directly (the same endpoint the app uses for burners):
>    `POST https://pm-amm-devnet.vercel.app/api/faucet` with
>    `{"wallet": "<J address>", "role": "player"}` → 1,000 mUSDC. (Limit: 1 claim
>    per wallet per hour.)
> 4. Disconnect J (Connect button → Disconnect), then click
>    **Try Demo — get a test wallet**. Burner F provisions in this browser; the
>    WalletBar shows its address and 1,000 mUSDC (topped up automatically when
>    low). **Fund F with devnet SOL from a faucet too** (paste F's address) —
>    without SOL, F cannot sign the copy in step 7. ~0.01 SOL is plenty.
> 5. All tokens are mock USDC (mUSDC) with no monetary value. Every market
>    MirrorMarkets creates is created through `/create-oracle` and resolves by
>    Pyth price — nobody can change the outcome. Markets already listed in
>    Discover that were not created that way (including the seeded markets you
>    trade in step 5) resolve at their creator's discretion; check the badge on
>    each market. Neither PREDICT nor MirrorMarkets has an external audit; this
>    is a Devnet demo, not mainnet-ready.
>
> **Rehearsal run — 2026-12-02 ~10:27–10:45 WAT (video rehearsal, cloud
> browser, no wallet extension).** The leader trade ran from the pre-funded
> demo wallet Trader A via script (the recording browser cannot connect a
> real wallet), and the follower copied in the browser as burner F. Every
> signature below is real and verified on-chain. Deviations from the
> judge flow are marked in the verification table at the end; nothing is
> invented.

---

## Step 1 — Landing page

**Clicks:** open the app at `/`.

**Expected:** branding ("MirrorMarkets"), the tagline *"Don't just predict. Follow
the people who get it right."*, a trending-markets grid (live Devnet markets with YES/NO
prices, liquidity, expiry countdowns), featured traders (Trader A / B / C), a live
activity feed (or an honest "No activity yet" state), a prominent
**Try Demo — get a test wallet** button, and a **Connect Wallet** button top right.
(Live check 2026-12-02 ~09:40 WAT via curl: homepage returns 200 and contains
"Connect Wallet", "Try Demo — get a test wallet" and the tagline. The 09:40 check ran before the button fix; the live button reads "Connect Wallet", verified in the video rehearsal screenshots.)

## Step 2 — Connect your own wallet (J, the leader)

**Clicks:** click **Connect Wallet** (top right) → pick **Phantom** (or Solflare;
Backpack appears via Wallet Standard) → approve in the wallet, on Devnet.

**Expected:** the WalletBar shows "Connected wallet (Phantom)" (or Solflare),
J's address, and J's SOL and mUSDC balances with a "Ready" status and the note
"Test tokens — no monetary value". Below it: "Signing with your connected Devnet
wallet — balances are read-only here, no faucet top-up. Disconnect from the
Connect button above to return to the demo wallets." **Write down J's full
address** — you will paste it as the copy leader in step 4. If the WalletBar
still shows a burner address, the wallet is not connected: check the wallet is
on Devnet and try again.

## Step 3 — Discover a real trader (Trader A)

**Clicks:** nav **Traders** → open **Trader A**'s profile
(`/trader/2TLJmckmT2m47mZXVSMMkGpEy1fxFrKCYuGPkNzF4C1E`).

**Expected:** public profile with wallet address (Solscan link), follower/following
counts, and verified performance: accuracy (resolved markets only), realized P&L, ROI,
resolved count, recent activity. If Trader A has fewer than 5 resolved predictions the
accuracy cell says "insufficient data" — performance is never invented. Current
figures (do not delete QA trades to polish them): A 6 trades, 2 resolved markets
(1/2), +0.53 mUSDC, 1.75% ROI; B 2 trades, 1/1, +0.64 mUSDC, 12.9% ROI
(see `docs/TRACTION.md`).

**Clicks (follow):** on Trader A's profile, click **Follow**. This is a SIWS
sign-in: the app fetches a nonce from `POST /api/auth/nonce`, J signs the
message `mirrormarkets wants you to sign in with your Solana account:\n<J>\n\nSign
in to MirrorMarkets (Solana Devnet — play money only).\n\nNonce: <nonce>` in the
wallet popup, and `POST /api/auth/verify` returns a 24 h session JWT. (If the
wallet does not support message signing, the app says so plainly instead of
signing with a different wallet.)

**Expected:** the button flips to **Unfollow** and the follower count increments
immediately. You are following Trader A **as J** — this demonstrates follow/SIWS
with a connected wallet. It does **not** make Trader A your copy leader: Trader A
will not trade during this demo, so no copy opportunity can come from him.

## Step 4 — Set up the follower (F) BEFORE the leader trades

This step is the one the old doc got wrong by omission. A pending copy
opportunity is created server-side by `POST /api/trades/record` **at the moment
the leader trade is recorded** — and only for followers who already have an
**enabled** server settings row for that leader. Settings saved after the leader
trade will never produce an opportunity for that trade. Do this step first.

**Clicks:**
1. Disconnect J: click the Connect button (top right, now showing J's address) →
   **Disconnect**. The WalletBar falls back to the last burner wallet.
2. Click **Try Demo — get a test wallet** (it is disabled while an external wallet
   is connected). Confirm the WalletBar shows **"My burner wallet — Your own demo
   wallet"**, F's address, ~1,000 mUSDC and the SOL you funded in "Before you
   start" (if SOL is 0.0000, stop and fund F first — step 7 cannot sign without it).
3. Nav **Copy** (`/copy`). If prompted, click **Sign in with wallet** — F signs the
   SIWS message locally with its browser keypair (no popup).
4. In **Leader wallet address**, paste **J's full address** from step 2 (not
   Trader A's address — Trader A will not trade).
5. Set the demo preset: **50% ratio, 5 mUSDC max per trade, 25 mUSDC max exposure,
   0.1 mUSDC minimum, Crypto, manual approval, enabled** (or click
   **Reset to demo preset (50% / 5 / 25 / Crypto / manual)**).
6. Click **Save to server**.

**Expected:** the note reads "Saved to the server — when this leader trades, a copy
opportunity will be created for you." The preview card shows what a copy of a
10 mUSDC leader trade sizes to (5.00 mUSDC under the preset). Copying is manual
only — there is no auto-copy switch anywhere. "Pending copy opportunities" is
empty right now — that is correct; nothing has been traded yet.

> **When a pending copy opportunity appears (exact rule, from
> `src/app/api/trades/record/route.ts` §6 + `src/lib/copy/engine.ts`):** the
> leader trade must be a **buy** (sells never create opportunities, and copies
> never copy other copies), the follower must have an **enabled** server
> `copy_settings` row for that leader **before** the trade is recorded, the
> market's category must be in the follower's categories (demo markets are
> "Crypto"), and the proposed amount `min(leader × ratio, maxPerTrade,
> remainingExposure)` must be at least the minimum trade (0.1 mUSDC). The
> opportunity is then listed under the follower's profile on `/copy` with the
> leader, market, side, leader size and proposed copy size.

## Step 5 — Leader makes a trade (J)

**Clicks:**
1. Reconnect J: **Connect Wallet** → Phantom/Solflare → approve. The WalletBar
   shows "Connected wallet (Phantom)" again and the burner switcher disappears.
2. Open **Discover** and pick a **live, active market with liquidity** (a price,
   a non-zero liquidity figure, and an expiry countdown still running). Check its
   badge first: the seeded markets available for trading here carry
   **"Creator resolves"** — that is expected, you are trading an existing market,
   not creating one, and this trade is not oracle-settled. Do **not** pick a
   market created at `/create-oracle` (see step 9): a fresh oracle market has zero
   reserves until seeded, and the first swap fails with `InsufficientLiquidity` —
   there is no seed-liquidity button in the app. Do not pick an expired/resolved
   market: the ticket is replaced with "trading is closed".
3. In the trade ticket: pick **YES**, enter **5 mUSDC**, review the quote
   (expected output, 2% PREDICT fee, 1% slippage, min output), click
   **Review YES trade** then **Sign & swap** and approve in the wallet.

**Expected:** the trade confirms on-chain; the UI shows **"Trade confirmed on-chain ✓"**
with the bought amount, the fee, and a Solscan Devnet link. The ticket records the
trade server-side automatically; if recording fails you instead see "Trade
confirmed on-chain, but the server recording endpoint did not accept it yet (API may not be deployed). The Solscan link above is the proof." — the trade is still real, but **no copy
opportunity will be created** (step 6 depends on the recording), so re-check the
`/copy` page before continuing. If signing fails with "Your wallet has no SOL to
pay the transaction fee…", J is out of SOL — fund it and retry. (Note: that
error message's suggested remedy, "switch to a pre-funded demo wallet (Trader A,
B or C)", is stale — the switcher wallets also hold 0 SOL. The real fix is the
faucet, as in "Before you start".)

> **Leader trade signature (video rehearsal 2026-12-02, Trader A as leader — deviation: no connected judge wallet in the recording browser):**
> - Signature: `5GhhdueBHsZzRYB9DsbAK3Hka5GAbGkypEJ6MX4QHUFovyDApbkcRETRYkYYvXr3JgdTatomx9SomE5PV6abxGQS`
> - Solscan: https://solscan.io/tx/5GhhdueBHsZzRYB9DsbAK3Hka5GAbGkypEJ6MX4QHUFovyDApbkcRETRYkYYvXr3JgdTatomx9SomE5PV6abxGQS?cluster=devnet (slot 528619349, err null — verified via RPC; the Solscan page itself returned HTTP 403 in the cloud browser, egress IP bot-blocked)
> - Market: #20657844745389 "Will SOL trade above $73 in the next 2 hours?" (plain pm-AMM, creator-resolved, seeded 10 mUSDC)
> - Side / amount: YES / 5 mUSDC (quote: 5,000,000 micro in → 8,546,199 micro YES, fee 100,000 micro)
> - Signed by: Trader A `2TLJmckmT2m47mZXVSMMkGpEy1fxFrKCYuGPkNzF4C1E` (pre-funded demo wallet, via `scripts/leader-trade-video-demo.ts`); recorded server-side HTTP 201, copy events created

## Step 6 — Follower receives the trade (F)

**Clicks:** Disconnect J (Connect button → Disconnect). The WalletBar falls back to
F ("My burner wallet"). Open **Copy** (`/copy`) → **Refresh** under "Pending copy
opportunities". Also open the landing page "Live activity" section (Mirror Feed).

**Expected:** a pending opportunity row reads "<J, shortened> bought YES 5 mUSDC
on <market name>" with "Proposed copy: 2.50 mUSDC" (50% of 5, under the 5 mUSDC
cap) and a **Review & copy** button. In the feed, J's trade is visible with
identity, market, side, size, and its signature + Solscan link.
If the list is still empty, check in order: (a) was step 4 saved **to the
server** before step 5 (local-only saves never create opportunities)? (b) is the
leader address in step 4 exactly J's address? (c) was the leader trade a YES/NO
**buy** on a "Crypto" market? (d) did the step-5 ticket report a recording
failure? Any "no" explains the empty list — fix it and re-run step 5 with a new
trade (a new trade creates a new opportunity; the old trade cannot be
retro-copied).

## Step 7 — Copy trade (F)

**Clicks:** on the pending opportunity, click **Review & copy**. The **Copy this
trade** modal shows the leader, market, "Leader bought 5 mUSDC YES", "Your copy
size 2.50 mUSDC (50% of leader, capped at 5 mUSDC)", your balance, and a
**fresh** quote fetched at review time (never the leader's quote): expected
output, 2% fee, 1% slippage, min output. Read the disclosure ("Manual approval
only: this copy executes only when you sign it, from your own wallet. No funds
move between wallets and nothing is copied automatically."). Click
**Sign & copy trade**. F signs locally in the browser — no wallet popup.

**Expected:** the copy executes from F's own wallet, verifies on-chain, and the
modal shows **"Copy confirmed on-chain ✓"** with the copied amount, the amount
paid, and F's own signature + Solscan link ("Transaction (yours)"). The modal
rejects over-limit, over-balance, expired-market, and already-executed copies
with a plain reason ("This copy is not eligible:" + reasons). If F shows the
low-SOL warning ("Your wallet has … SOL — every trade needs a little SOL…"),
fund F from a faucet and retry.

> **Follower copy signature (video rehearsal 2026-12-02):**
> - Signature: `4ZPXAmCUnFXhWGGkDkdcMWNof2PgKHv6EAAs2BA2zdG9Y3AZKuwJBDnDDMqKj7a1nrmUbibcNnzdf17ds2m35ZvB`
> - Solscan: https://solscan.io/tx/4ZPXAmCUnFXhWGGkDkdcMWNof2PgKHv6EAAs2BA2zdG9Y3AZKuwJBDnDDMqKj7a1nrmUbibcNnzdf17ds2m35ZvB?cluster=devnet (slot 528622469, err null — verified via RPC; Solscan page itself returned HTTP 403 in the cloud browser)
> - Copied amount: 2.50 mUSDC (50% of the leader trade, capped at 5 mUSDC) → 3.63 mUSDC YES tokens; copy event `7dd79a8d-bde1-414d-8668-b551d23b532b` status `executed`
> - Signed by: F (burner `DDTKmSinatHZiNwTxsQeoUJhaqQTVyoDrwm8X6vqzr1B`), in the browser, from the Copy modal

## Step 8 — Verify both trades (J and F)

**Clicks:** open both Solscan links from steps 5 and 7. Open **Portfolio** while on
F, then reconnect J and open `/trader/<J address>` (J's own profile).

**Expected:** two separate transactions, two separate signatures, two independent
positions and balances. J and F each hold their own YES/NO tokens; no funds moved
between wallets. F's Portfolio lists the copied position and its history
distinguishes copied from original trades (copied rows carry the "copy" badge in
the feed). J's profile shows the leader trade. (Paste both Solscan URLs here after
rehearsal.) What you will **not** see: the trade attributed to Trader A's profile
— J's trade belongs to J, F's copy belongs to F. That is the correct wallet model.

## Step 9 — Oracle settlement: create one, inspect two settled ones

**Part A — create (J). Clicks:** reconnect J, nav **Create oracle**
(`/create-oracle`). The page first checks on-chain whether the settlement program
is deployed; signing stays disabled ("Settlement program not deployed — creation
disabled") until that check reads true. With the program deployed (wrapper
`CiE1Htbx1CobxFiSH5u8NrEEc2mKN47oUgjokkXRo3gM`), fill in: asset **SOL/USD**
(the only feed with a fresh devnet push account — BTC/USD and ETH/USD push
accounts are stale, so those markets can only settle via the pull path, which
needs a Hermes API key the demo does not have), operator **Above**, a target
near the live SOL price, duration **1 hour** (shortest offered: 1 h / 6 h / 24 h /
7 d). Leave the defaults: observation window 3600 s after expiry, max staleness
300 s, max confidence 2% of price, settle timeout 7 days. Click
**"Create oracle market as Connected wallet (Phantom)"** and approve in the
wallet.

**Expected (Part A):** "Oracle market created — #<id>" with the market PDA, the
config PDA, a "View creation transaction on Solscan ↗" link and "Open the market
→". Creating funds the wrapper's authority PDA with **0.05 SOL** (rent for the
market, mints, vault and metadata) plus gas — this is why "Before you start"
asks for ≥0.1 SOL. The config summary states the rule plainly: "These rules
cannot change once trading begins — there is no update instruction. The creator
cannot resolve this market by hand, and no one can change the outcome."
**Honest limits, say them out loud:** the shortest duration is 1 hour, so no
settlement can be watched live inside this demo — settlement happens after
expiry, permissionlessly, from the Pyth price (push path for SOL/USD). And the
market you just created **cannot be traded yet**: a fresh oracle market has zero
reserves, so the first swap fails `InsufficientLiquidity` until someone seeds
liquidity (the demo's two settled markets were seeded with 10 mUSDC each by
script; there is no seed-liquidity button in the app). Trade the copy loop on a
seeded Discover market (step 5), not on a fresh oracle market.

**Part B — inspect settled oracle markets (no wallet needed). Clicks:** open
`/market/166534357407595` and `/market/158856991544400`.

**Expected (Part B):** each market page carries the **"Oracle-settled"** badge and
an Oracle Settlement panel reading **"Settlement — oracle-resolved by Pyth
Network"** with status **"Settled"**:
- #166534357407595 — "Settled: YES won", observed price **$72.73**, settle tx
  `2E2uMKyzjtaTHNkA3ieVQzs3kRZ5fsspBTx4hXyCuk5Q6kB7oi58h5VVsMXcAg6NowHidCmtBmuyuKjo6roS3igC`
  (slot 528596485, `fallback: false`). Trader A claimed 8.611197 mUSDC on it.
- #158856991544400 — "Settled: NO won", observed price **$72.7441**, settle tx
  `2AsnvxybSDQAXKMK3N9eVLgvRfYFQXQ9C4p9t3t4wgvAV6c8evptovyDeoRFbGyGQxCv7W7ogsuFvLZG8mMm9ZoX`
  (slot 528597000, `fallback: false`). The losing claim paid 0, as expected.
The panel shows the rule (target, operator, observation window, max confidence,
7-day timeout fallback) and that "Settlement is permissionless: anyone can submit
the settle transaction once the market has expired." **Old markets stay
creator-resolved:** every market created before the wrapper — including all 9
original rehearsal markets — keeps its creator as authority forever and can only
be resolved by its creator. Oracle settlement applies only to wrapper-created
markets; there is no migration and no authority-transfer instruction. (Full
evidence: `docs/TRACTION.md`, oracle sections; architecture:
`docs/ORACLE_SETTLEMENT_ARCHITECTURE.md`.)

## Step 10 — Portfolio and reputation

**Clicks:** as **F**, open **Portfolio** → check available mUSDC, the copied
position, copied vs original trade history. As **J** (reconnect), open J's profile
(`/trader/<J address>`) → the leader trade just made. Open **Trader A**'s profile
→ verified trades and resolved predictions building the performance history.

**Expected:** F's copied position is listed; the history distinguishes copied from
original trades. If no market has resolved yet, the UI shows "insufficient data" for
accuracy/realized profit — it does **not** fabricate a completed prediction or a
realized profit. Portfolio also shows claimable winnings on any resolved market
where the wallet holds winning tokens; claiming is a separate signed transaction
per market (verified on the settled oracle markets in `docs/TRACTION.md`).

---

## Failure cases the demo also covers

| Case | How to see it | Expected UI |
|---|---|---|
| Insufficient balance | Enter an amount above the wallet's mUSDC balance | "You don't have enough play mUSDC for this trade. Lower the amount, or top up via the PREDICT faucet and try again." — trade blocked |
| Expired / resolved market | Open an expired or resolved market | Ticket replaced with "trading is closed" |
| Stale quote | Wait 30+ s on the review screen | Fresh quote fetched before signing; stale quote never signed |
| Copy over exposure cap | Set max exposure below the proposed size | Copy modal lists the reason and disables signing |
| Copy disabled | Turn copy off in settings | Opportunity shows "Copy trading is disabled for this trader." |
| Duplicate copy | Execute the same opportunity twice | Second attempt rejected as already executed |
| No pending opportunity | Trade as leader before saving follower settings to the server | `/copy` stays empty — see step 6 checklist; settings must pre-date the trade |
| Fresh oracle market, no liquidity | Trade on a market just created at `/create-oracle` | Swap fails `InsufficientLiquidity` — no seed-liquidity button in the app |
| No SOL (either wallet) | Try to trade with 0 SOL | "Your wallet has no SOL to pay the transaction fee…" — fund from a faucet (the message's "switch to a pre-funded demo wallet" remedy is stale; switcher wallets also hold 0 SOL) |
| Supabase not configured | Run with no Supabase env vars | Social sections show "not configured" states; on-chain trading still works |

## Traction log (video rehearsal 2026-12-02 ~10:27–10:45 WAT — real numbers only)

- Users (demo wallets that traded): Trader A `2TLJmckmT2m47mZXVSMMkGpEy1fxFrKCYuGPkNzF4C1E` (leader), burner F `DDTKmSinatHZiNwTxsQeoUJhaqQTVyoDrwm8X6vqzr1B` (follower); builder `FqbhAP1wSPRRtCpwrHYqcfGTkYdwUTt7kb2xytTNeGcZ` created/seeded the markets
- Trades executed (with signatures above): 2 — leader 5 mUSDC YES (`5GhhdueB…`), copy 2.50 mUSDC YES (`4ZPXAmCU…`)
- Volume transacted (mUSDC): 7.50 (5.00 leader + 2.50 copy)
- Markets created in the demo (judge, via /create-oracle only): #159007109036723 "Will SOL/USD trade above $68.76 at expiry?" — created **via script**, not via the browser `/create-oracle` page (the recording browser has no connected wallet to sign with); create sig `qdwum6xnWHDZoXccfdQD2aNoSV8VfDVNMq3AwAb421p1Nw8xbfaihr35PEtKzmZCKqr84DCTFA9MzYWwfJ88WZG`, seeded 10 mUSDC via deposit sig `5MqHTQwv4m9KL39GitbfNLYmNbjmApUNfpLQiLgHHrNUN1NbMyyaGDs1BLeguLFbzkLCipaGbPeSuvd3mbrCauWo`; expiry 2026-12-02T10:41:58Z (11:41:58 WAT); the `/create-oracle` page itself was shown in the browser
- Discover markets traded in the demo (pre-existing, creator-resolved — traded only, not created): #20657844745389 "Will SOL trade above $73 in the next 2 hours?" (plain pm-AMM, seeded 10 mUSDC, expiry 2026-12-02T11:07:55Z)
- Oracle markets created / settled in the demo: created #159007109036723 (1 h, pending settlement at end of the run); settled markets **inspected** (settled earlier, not in this run): #166534357407595 (YES, $72.73) and #158856991544400 (NO, $72.7441)
- See also: `docs/TRACTION.md` (real signatures only, no projections).

---

## What this demo still cannot do in the browser (honest limits)

- **No live oracle settlement inside the demo.** Shortest oracle duration is
  1 hour; settlement needs a fresh push observation published after expiry
  (AtExpiry policy) and is permissionless, not automatic. The timeout-fallback
  path (7 days) and the Hermes pull path (BTC/ETH) are unverified; the pull
  path needs a Hermes API key, which the demo does not have.
- **No trading on a freshly created oracle market.** Zero reserves until seeded;
  no seed-liquidity UI exists. Seeding is a script/SDK operation.
- **No copy from Trader A/B in the browser.** The judge cannot sign for the
  profiled rehearsal wallets, and the WalletBar "Trader A/B/C" entries are
  different, fresh per-browser wallets. The reproducible copy loop is
  judge-as-leader → burner-as-follower (steps 4–7).
- **SIWS with a connected wallet is code-routed but not yet browser-verified.**
  `useWallet().signMessage` routes to the adapter when connected (and errors
  plainly if the wallet lacks `signMessage`); the 2026-12-02 verification used
  burner SIWS only. Step 3's follow must be re-verified with Phantom/Solflare.
- **mUSDC for a connected wallet needs a manual faucet call** (POST to the
  PREDICT faucet API, outside the app UI). The app faucets burners only.
- **The 0-SOL error text is stale** (`src/lib/errors/friendly.ts`
  `NO_SOL_MESSAGE`, repeated in `CopyModal.tsx`): "switch to a pre-funded demo
  wallet (Trader A, B or C)" does not resolve the block — those wallets also
  hold 0 SOL. Cosmetic; the faucet is the fix.

---

## Verification run — video rehearsal 2026-12-02 ~10:27–10:45 WAT (cloud browser, no wallet extension)

> **6 PASS, 3 PARTIAL, 1 NOT VERIFIED, 0 BLOCKED** on the steps as rehearsed. The PARTIALs and the NOT VERIFIED are the connected-wallet steps: the cloud browser has no wallet extension,
> so no real wallet was connected and no judge-as-leader trade was signed in
> the browser. The leader role was played by pre-funded Trader A via script;
> the follower role ran fully in the browser as burner F. The rehearsal also
> found and fixed a real bug (see step 6 note): the copy-opportunities list
> was always empty in the browser because the `copy_events` RLS policy
> (`auth.uid() = follower_id`) can never match a wallet user — fixed in
> commit `f6ea4f48` by reading `GET /api/copy/opportunities` instead, with
> 5 new tests (`tests/copy-opportunities-hook.test.ts`). Full suite after the
> fix: 225/225 tests, tsc clean, build compiles. The previous verification
> (2026-12-02 ~03:57–03:59 WAT, old doc) found the old demo NOT executable
> end-to-end: 7 pass, 1 partial, 2 blocked. That record is kept in git history.

| Step | Result | Note |
|---|---|---|
| 1 Landing | PASS | Hero, tagline, live ticker, FollowBand, "Follow top traders" CTA, bold green **Connect Wallet** top right (the doc's "Select Wallet" wording is stale — the adapter default was replaced; see the button fix) |
| 2 Connect wallet (J) | NOT VERIFIED | Cloud browser has no wallet extension. The Connect Wallet modal was shown (Phantom + Solflare) but no wallet was connected and no J address recorded. Live signing with a real wallet still needs a human with Phantom/Solflare. |
| 3 Trader A profile + Follow (SIWS as J) | PARTIAL | Profile + Follow verified, but as burner F, not as connected J: SIWS sign-in as F completed, Follow clicked, Trader A went from 1 to **2 followers**, button flipped to Unfollow. Verified performance shown (0.53 mUSDC, 1.8% ROI, 6 trades). Follow-as-connected-wallet still needs a human. |
| 4 Follower setup (F, settings saved to server) | PASS | F `DDTKmSinatHZiNwTxsQeoUJhaqQTVyoDrwm8X6vqzr1B` (1,000 mUSDC, 0.05 SOL). Leader set to Trader A `2TLJmckm…` (deviation: Trader A, not a connected judge wallet, plays the leader — no extension in the recording browser). Preset 50% / 5 / 25 / Crypto / manual applied; "Saved to the server" confirmed. |
| 5 Leader trade (J, 5 mUSDC YES) | PASS (deviation) | Trader A bought 5 mUSDC YES on #20657844745389, sig `5GhhdueB…`, slot 528619349, err null; recorded HTTP 201 with copy events created. Signed by Trader A via script, not by a connected judge wallet. |
| 6 Pending opportunity (F) | PASS | After the RLS fix, the row appeared: "2TLJmc…zF4C1E bought YES 5.00 mUSDC on Will SOL trade above $73 in the next 2 hours? — Proposed copy: **2.50 mUSDC**". First attempt (pre-fix) showed "No pending copy opportunities" while the API already had the event — the bug, fixed in `f6ea4f48`. |
| 7 Copy trade (F) | PASS | Modal showed the fresh quote (3.63 mUSDC YES, 2% fee, 1% slippage); F signed in the browser; **"Copy confirmed on-chain ✓"** — paid 2.50 mUSDC, received 3.63 YES, sig `4ZPXAmCU…`, slot 528622469, err null (RPC-verified). |
| 8 Verify both trades | PARTIAL | Both txs verified on-chain via RPC (leader slot 528619349, copy slot 528622469); F's Portfolio lists the copied position; market page shows the trades. Solscan pages could NOT be opened in the cloud browser (HTTP 403, egress IP bot-blocked) — signatures are real and verifiable, but the Solscan-page step was not browser-verified. |
| 9 Oracle create (J) + settled markets | PARTIAL | Part A as written (create in the browser as J) not run — no connected wallet. Fresh oracle market #159007109036723 created via script (1 h, target $68.76, seeded 10 mUSDC, create sig `qdwum6xn…`, deposit sig `5MqHTQwv…`) and inspected in the browser: "Oracle-settled" badge + "Settlement — oracle-resolved by Pyth Network" panel, "Pending settlement". `/create-oracle` page shown in the browser. Part B PASS: both settled markets inspected with Oracle Settlement panels (YES $72.73 / NO $72.7441). |
| 10 Portfolio / reputation | PASS | F's Portfolio lists the copied position in #20657844745389; Trader A's profile shows verified performance with no fabricated accuracy. |

**Live read-only checks done for this rewrite (curl, 2026-12-02 ~09:40 WAT — no
browser, no transaction signed):** homepage `https://mirrormarkets.vercel.app/`
returns 200 and contains "Connect Wallet", "Try Demo — get a test wallet" and the
tagline; `/create-oracle` returns 200; `GET /api/copy/opportunities` without
`?follower=` returns 400 `{"error":"Query param ?follower=<solana address> is
required."}` (safe read-only check). The deployed `/create-oracle` HTML is
server-rendered before the client-side deployment check runs, so it cannot
confirm the settlement program reads as deployed in the browser — step 9 must
verify the "Create oracle market as …" button is enabled live.
