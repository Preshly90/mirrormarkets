# MirrorMarkets — Judge Demo (10 steps)

> **Hackathon:** Solana Perps and Prediction Markets (deadline Tue 8 Dec 2026, 22:00 WAT).
> **Product:** social prediction trading on the PREDICT pm-AMM, Solana Devnet only.
> **Tagline:** "Don't just predict. Follow the people who get it right."
>
> **Demo wallets (Devnet burner wallets, provisioned in the browser):**
> - **A — Trader A** — established forecaster (copy source)
> - **B — Trader B** — follower (copies A at 50% / 5 mUSDC max per trade / 25 mUSDC max exposure / Crypto / manual approval)
> - **C — Trader C** — second trader, for comparison
>
> **Before you start:** open the app, confirm the WalletBar shows a wallet with an
> mUSDC balance (Try Demo provisions one and the faucet tops it up). **You also
> need devnet SOL in that wallet before you can trade — the faucet tops up mUSDC
> only, never SOL, and every trade needs a little SOL for the network fee.**
> Get free devnet SOL yourself for the wallet address shown in the WalletBar
> (about 0.01 SOL is plenty): https://faucet.solana.com or
> https://devnetfaucet.org. Until the wallet holds SOL, "Sign & swap" will
> refuse with a plain message saying so. All tokens are
> mock USDC (mUSDC) with no monetary value. Markets resolve at their creator's
> discretion; there is no oracle. Neither PREDICT nor MirrorMarkets has an external
> audit; this is a Devnet demo, not mainnet-ready.
>
> **Signatures below are TODO** — the rehearsal agent fills them in after the live
> rehearsal run, with Solscan Devnet links. Never invent a signature.

---

## Step 1 — Landing page

**Clicks:** open the app at `/`.

**Expected:** branding ("MirrorMarkets"), the tagline *"Don't just predict. Follow the
people who get it right."*, a trending-markets grid (live Devnet markets with YES/NO
prices, liquidity, expiry countdowns), featured traders (Trader A / B / C), a live
activity feed (or an honest "No activity yet" state), and a prominent **Try Demo**
button.

## Step 2 — Connect wallet (Try Demo)

**Clicks:** click **Try Demo — get a test wallet** in the hero.

**Expected:** a demo wallet is provisioned in the browser; the UI shows its address
and mUSDC balance, labelled "test tokens with no monetary value". The WalletBar at the
top shows the same wallet, its SOL balance, and a "Ready" status. Switching wallets
in the WalletBar changes only the active signer — it never moves funds.

## Step 3 — Discover a trader

**Clicks:** nav **Traders** → open **Trader A**'s profile.

**Expected:** public profile with wallet address (Solscan link), follower/following
counts, and verified performance: accuracy (resolved markets only), realized P&L, ROI,
resolved count, recent activity. If Trader A has fewer than 5 resolved predictions the
accuracy cell says "insufficient data" — performance is never invented.

## Step 4 — Follow trader

**Clicks:** on Trader A's profile, click **Follow**. (Requires Supabase configured and
a wallet sign-in (SIWS); if social features are unavailable the page says so plainly
instead of pretending the follow worked.)

**Expected:** the button flips to **Unfollow** and the follower count increments
immediately.

## Step 5 — Configure copy trading

**Clicks:** click **Copy Trader** (or nav **Copy**) → set the demo preset:
**50% ratio, 5 mUSDC max per trade, 25 mUSDC max exposure, 0.1 mUSDC minimum,
Crypto, manual approval, enabled** → Save (or **Reset to demo preset**).

**Expected:** the settings form shows the preset; the preview card shows what a copy
of a 10 mUSDC leader trade sizes to (5.00 mUSDC under the preset). Copying is manual
only — there is no auto-copy switch anywhere.

## Step 6 — Leader makes a trade

**Clicks:** WalletBar → switch to **Trader A**. Open a live market from **Discover**.
In the trade ticket: pick **YES**, enter an amount (e.g. 5 mUSDC), review the quote
(expected output, 2% PREDICT fee, 1% slippage, min output), click **Review** then
**Sign & swap**.

**Expected:** the trade confirms on-chain; the UI shows **"Trade confirmed on-chain ✓"**
with the bought amount, the fee, and a Solscan Devnet link.

> **Leader trade signature (rehearsal fills in):**
> - Signature: `TODO`
> - Solscan: `TODO`
> - Market: `TODO` (market id + name)
> - Side / amount: YES / `TODO` mUSDC

## Step 7 — Follower receives the trade

**Clicks:** WalletBar → switch back to **Trader B**. Open the **Mirror Feed** (landing
page "Live activity" section, or the trader's profile activity).

**Expected:** Trader A's trade is visible with identity, market, side, size, and its
signature + Solscan link, and a **Copy** button (on the Copy page's pending
opportunities list).

## Step 8 — Copy trade

**Clicks:** **Copy** page → **Review & copy** on the pending opportunity. Review the
proposed amount (from B's settings: min(leader × 50%, 5 mUSDC, remaining exposure)),
the **fresh** quote fetched at review time (never the leader's quote), expected output,
2% fee, 1% slippage. Read the disclosure in the modal. Click **Sign & copy trade**.

**Expected:** the copy executes from Trader B's own wallet, verifies on-chain, and
shows B's own signature + Solscan link. The modal rejects over-limit, over-balance,
expired-market, and already-executed copies with a plain reason.

> **Follower copy signature (rehearsal fills in):**
> - Signature: `TODO`
> - Solscan: `TODO`
> - Copied amount: `TODO` mUSDC (expected: 50% of the leader trade, capped at 5 mUSDC)

## Step 9 — Verify both trades

**Clicks:** open both Solscan links from steps 6 and 8; open **Portfolio** while on
Trader B, then switch to Trader A and open A's profile.

**Expected:** two separate transactions, two separate signatures, two independent
positions and balances. A and B each hold their own YES/NO tokens; no funds moved
between wallets. (Paste both Solscan URLs here after rehearsal.)

## Step 10 — Portfolio and reputation

**Clicks:** as **Trader B**, open **Portfolio** → check available mUSDC, the copied
position, copied vs original trade history. As **Trader A**, open the profile →
verified trades and resolved predictions building the performance history.

**Expected:** B's copied position is listed; the history distinguishes copied from
original trades. If no market has resolved yet, the UI shows "insufficient data" for
accuracy/realized profit — it does **not** fabricate a completed prediction or a
realized profit.

---

## Failure cases the demo also covers

| Case | How to see it | Expected UI |
|---|---|---|
| Insufficient balance | Enter an amount above the wallet's mUSDC balance | "Insufficient mUSDC balance" — trade blocked |
| Expired / resolved market | Open an expired or resolved market | Ticket replaced with "trading is closed" |
| Stale quote | Wait 30+ s on the review screen | Fresh quote fetched before signing; stale quote never signed |
| Copy over exposure cap | Set max exposure below the proposed size | Copy modal lists the reason and disables signing |
| Copy disabled | Turn copy off in settings | Opportunity shows "Copy trading is disabled for this trader." |
| Duplicate copy | Execute the same opportunity twice | Second attempt rejected as already executed |
| Supabase not configured | Run with no Supabase env vars | Social sections show "not configured" states; on-chain trading still works |

## Traction log (rehearsal fills in — real numbers only)

- Users (demo wallets that traded): `TODO`
- Trades executed (with signatures above): `TODO`
- Volume transacted (mUSDC): `TODO`
- Markets created for the demo: `TODO`
- See also: `docs/TRACTION.md` (real signatures only, no projections).

---

## Verification run — 2026-12-02 ~03:57–03:59 WAT (browser, read-only, no tx signed)

Walked all 10 steps live on https://mirrormarkets.vercel.app. Result: **7 pass,
1 partial, 2 blocked. The demo as written is NOT executable end-to-end in the
browser** — see the two blockers below. The on-chain copy flow itself is already
proven separately (devnet round item 4 PASS: 1 follower trade + 1 executed event
on market #49009518221096).

| Step | Result | Note |
|---|---|---|
| 1 Landing | PASS | Brand, tagline, trending markets, featured traders, Try Demo all present |
| 2 Try Demo | PASS | Burner KtsALH…Nozsz7, 2,000 mUSDC, 0.0000 SOL, "Ready" |
| 3 Trader A profile | PASS | A: 0.53 mUSDC P&L, ROI 1.8%, 6 trades, 1/2 resolved, 6 activity rows with Solscan links |
| 4 Follow | PASS | Button → Unfollow, count 0 → 1 |
| 5 Copy settings | PASS | Preset exactly as specified (50% / 5 / 25 / Crypto / manual); "Saved to the server" |
| 6 Leader trade | **BLOCKED** | See blocker 1 |
| 7 Feed | PASS | A's recorded trades visible with Solscan links; blocked step-6 trade correctly absent |
| 8 Copy trade | **BLOCKED** | No pending opportunity existed (step 6 never executed); see blocker 1 |
| 9 Verify both trades | PARTIAL | B's profile shows 2 trades (0.64 mUSDC, 12.9%, 1/1) but the WalletBar "Trader B" is a different wallet, so Portfolio shows no history; no copied-vs-original labels anywhere |
| 10 Portfolio | PASS | Burner portfolio renders honest empty states (2,000 mUSDC, 0 SOL, no positions) |

**Blocker 1 — no demo wallet in the browser holds devnet SOL.** Step 6 (market
"Sutli demo: SOL above $74 at 12-20 21:00 UTC?", id 124397612971206, quote 5 mUSDC →
7.40 YES) failed at "Sign & swap" with, verbatim: "Your wallet has no SOL to pay
the transaction fee. Solana charges a tiny SOL fee on every trade, and this demo
wallet only holds play mUSDC — the faucet tops up mUSDC, not SOL. Get free devnet
SOL for this wallet address, or switch to a pre-funded demo wallet (Trader A, B or
C) and try again." The remedy in the message does not work: every wallet in the
switcher also showed 0.0000 SOL. Step 8 follows from step 6 (no leader trade, no
opportunity). **Until a browser wallet holds SOL, steps 6 and 8 cannot run.**

**Blocker 2 — WalletBar demo wallets are NOT the profiled Trader A/B.** The
WalletBar generates fresh per-browser keypairs under `mirror-demo-a/b/c`; in this
run "Trader A" was CvMMJdMZvRg1dxjn1syXQda7z6D89wNXS3UepPYBXhCK (not the profiled
2TLJmckm…) and "Trader B" was WAYtRG5APCbPbFpug5yUzDteE3GyhYT97JPY69YDk7W (not
77ePZVv9…). So a trade made "as Trader A" in the browser would not attribute to
the Trader A profile, and Portfolio for the switched wallet shows none of the
recorded history (step 9 partial). The fixed addresses in
`src/lib/wallet/demo-wallets.ts` are used for stats/display only.

**What the demo needs before judges run it (decision recorded 2026-12-02 ~06:13
WAT — judges get their own devnet SOL):** the "Before you start" section above
now tells judges to fund their own wallet with devnet SOL from a faucet
(faucet.solana.com or devnetfaucet.org) before trading. A SOL top-up path funded
from the builder wallet was considered and NOT chosen. Still open: the WalletBar
demo wallets are fresh per-browser keypairs, not the profiled rehearsal wallets,
so this doc's "switch to Trader A" steps need rewriting to match the real wallet
model (a browser trade will not attribute to the Trader A profile). Do not claim
the 10-step demo is executable until that rewrite is done and the walkthrough
passes end to end with a SOL-funded browser wallet.
