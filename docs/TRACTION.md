# MirrorMarkets — Traction (real devnet results only)

> Every number here comes from a real on-chain result on Solana Devnet.
> No projected numbers are ever listed. All amounts are mock USDC (mUSDC),
> which has no monetary value. Devnet-only play money; oracle-settled for markets
> MirrorMarkets creates, creator-controlled for pre-existing PREDICT markets;
> no external audit.

## Summary (as of 2026-12-02 ~01:24 WAT — after the first on-chain rehearsal)

| Metric | Real value |
|---|---|
| Demo users (wallets funded) | 4 |
| Markets created | 9 (6 short-duration + 3 × 24h; 2 resolved) |
| Trades executed | 3 (Trader A ×2, Trader B copy ×1) |
| Volume transacted | 12.5 mUSDC (5 + 5 + 2.5) |
| Markets resolved | 2 (#267361431037972 YES, #219848775636803 NO) |
| Winnings claimed | 2 (A 15.5231 mUSDC, B 3.1433 mUSDC) |

## Demo wallets funded — 2026-12-02

Each wallet claimed 1,000 mUSDC from the pm-AMM faucet
(`https://pm-amm-devnet.vercel.app/api/faucet`, role `player`).
Balances below are the FINAL balances after the rehearsal
(verified via the devnet RPC ~01:24 WAT).

| Wallet | Address | mUSDC | SOL |
|---|---|---|---|
| A — Trader A (forecaster) | `2TLJmckmT2m47mZXVSMMkGpEy1fxFrKCYuGPkNzF4C1E` | 1,005.523099 | 2.0 |
| B — Trader B (follower) | `77ePZVv9oK3qwbBpzjRZPVCNXnbVRmhuEVjHZ8D2Wj6U` | 1,000.643262 | 1.0 |
| C — Trader C (comparison) | `8uqtbGySpcgDNYQEo3xAWWB2HpM1g5cpY1EacJhGy4Ez` | 1,000 | 1.0 |
| Builder (demo-market creator) | `FqbhAP1wSPRRtCpwrHYqcfGTkYdwUTt7kb2xytTNeGcZ` | 910.125 | 15.7498 |

Builder mUSDC is 910.125, not 910: the extra 0.125 is the creator's 50%
share of the 2% swap fees on its own markets (3 swaps × 2% fee × 50%).
Builder SOL fell from 16 to 15.7498 across 9 market creations + 2 resolutions.

Solscan (devnet) account links:

- A: https://solscan.io/account/2TLJmckmT2m47mZXVSMMkGpEy1fxFrKCYuGPkNzF4C1E?cluster=devnet
- B: https://solscan.io/account/77ePZVv9oK3qwbBpzjRZPVCNXnbVRmhuEVjHZ8D2Wj6U?cluster=devnet
- C: https://solscan.io/account/8uqtbGySpcgDNYQEo3xAWWB2HpM1g5cpY1EacJhGy4Ez?cluster=devnet
- Builder: https://solscan.io/account/FqbhAP1wSPRRtCpwrHYqcfGTkYdwUTt7kb2xytTNeGcZ?cluster=devnet

## SOL blocker — CLEARED 2026-12-02 ~01:09 WAT

20 devnet SOL landed in the builder wallet via https://devnetfaucet.org
(the user authorised the third-party GitHub app "Devnet Faucet by ferric"
himself and completed its X whitelist steps from @anonpresh). What had
failed before that:

- pm-AMM faucet: returns `{"ok":true,"amount":1000,"sol":0,"solSkipped":"reserve"}`
  for every role — its SOL reserve is empty. It still dispenses the 1,000 mUSDC.
- Public RPC airdrop (`api.devnet.solana.com` `requestAirdrop`): closed —
  `410 Gone`. faucet.solana.com also failed (Cloudflare Turnstile; the page
  says AI agents should not use it).

The builder then funded the demo wallets with SOL directly
(`scripts/fund-from-builder.ts`, 1 SOL each):

- Builder → A, 1 SOL — [tx](https://solscan.io/tx/xKjjDh2FDpm6pZy6JXZDuToMm6i7fPpN2DUNMiE74pudYnVB4wbMuWrGTNpzMxBoaMhxydRbGZh4PuHLiA5NFYV?cluster=devnet) (slot 528480716; landed during the websocket-confirmation incident below)
- Builder → A, 1 SOL — [tx](https://solscan.io/tx/wArQ1q3n7AJFwfoPKTg3GPkEJfXfBHhMDrCaVDKKEpSHWnLuVYzjVVeCoyFqpacEsHXLQ64oGTaXJSoGnQf4EFA?cluster=devnet) (slot 528481154)
- Builder → B, 1 SOL — [tx](https://solscan.io/tx/3VSFdXqkkBkmgJfv9HAp9vEfAKxwZkbxzcyvfqgccMYPK1ByHtQZpKzBbaBTQ5ZJxX3EFUgt1xyditaTLpovX8A4?cluster=devnet) (slot 528481164)
- Builder → C, 1 SOL — [tx](https://solscan.io/tx/42Jg27m9M8ua7hng48uUpzzPqqujM86tMR54krGBEphiRjvGtGBjP8x3G4SS9CQy36aPDMUBENxKzFVBzDLfs2wM?cluster=devnet) (slot 528481175)

Environment quirk found during the rehearsal: the VM's egress proxy breaks
wss:// to `api.devnet.solana.com` (TLS "wrong version number"), so the stock
websocket-based `confirmTransaction` always times out after 30s even when
the transaction landed. `scripts/common.ts` now overrides the connection's
`confirmTransaction` with an HTTP-polling implementation (`confirmHttp` /
`patchConfirmHttp`); this also fixes the pm-AMM SDK path, which calls
`connection.confirmTransaction` inside `sendAndConfirm`. App code
(`src/lib/solana/connection.ts`) was NOT touched — browsers do not have
this websocket problem.

Program quirk found during the rehearsal: the pm-AMM program rejects a
300s market duration with `InvalidDuration` (6012). Probing with
`scripts/probe-duration.ts` (simulation only, no SOL spent) showed 301s
passes and 300s fails — the rule is duration strictly > 300s, and the
300s market failed because on-chain time had advanced past `now + 300`
by execution. `scripts/create-demo-markets.ts` now uses 360s as the
shortest duration (6–16 min shorts). ARCHITECTURE.md R11 ("durations
≥300 s") is therefore wrong in practice and needs correcting to ">300 s,
≥360 s with margin".

## Rehearsals / markets / trades

Recorded below with real signatures (all 20 rehearsal transactions were
re-verified via `getTransaction` after the run: every one resolves to a
slot with `err: null`).

## Demo markets — 2026-12-02T00:15:00.486Z

- Builder: `FqbhAP1wSPRRtCpwrHYqcfGTkYdwUTt7kb2xytTNeGcZ`
- Market #267361431037972 "Will BTC close above $100k in the next 6 minutes?" (360s) — PDA `4vNpgkHkXBeATzsP6de3wwJHi6nR6ZAr68YM3pTLgTN` — [create tx](https://solscan.io/tx/48tTTMuLKTPVtHJ72Zpx1oNaLv2k74JZn8ZGccBBmwRm9R87kXc85rjt1dx3LLvStByhYycSGQCKADo9aoSD2Ahj?cluster=devnet)
- Market #219848775636803 "Will SOL outperform BTC over the next 8 minutes?" (480s) — PDA `B83TJK4yyDcGLWcv3H6itMijpww33dXEpWu8sKXJbGML` — [create tx](https://solscan.io/tx/5z6MmZefmEkWTSS5UNdkyF9nnS8Z7SHW3DADZyNZD4SCKgj4rYYagzwDBmrC5qTFdrK7s2AxjMkW49P1Kpo6nbQo?cluster=devnet)
- Market #217874885235321 "Will ETH trade above $4,000 in the next 10 minutes?" (600s) — PDA `4HioAtU19KcATM3K1gcjKMKzrN3apNWzRqd5BtVU3qeM` — [create tx](https://solscan.io/tx/5pYuKC9wTaYT8PYPmjBGrPMVZQMYYunsTbUrHZ56dXtx4H3aJ7DUBhw5nWYV8bEkUKkbc6ASww8Mva4mX7MZer76?cluster=devnet)
- Market #2504757502875 "Will BTC volatility spike in the next 11 minutes?" (660s) — PDA `5dV2PFEBQdRHRhUss7uFtM596vP4ujen7ZRzmYNYDQ1t` — [create tx](https://solscan.io/tx/RbM4JqJcBEM3aDna5fup6v9M26RMqNRhFMobjDXQHy7sXpA3J9d2sn46GfKSVjJxykrZ2bET4gkzirs7er54tKx?cluster=devnet)
- Market #116200930737282 "Will SOL close the next 13 minutes in the green?" (780s) — PDA `Hfm7fgDh4vQeHUKjHSwLsgFRTb22ggicigsTzB46ELfr` — [create tx](https://solscan.io/tx/63Su1qiR5hgLHLWuxLd5Xwzh7AXHGF1fT5vYBTBugmb77u6ip6RNKiFd1jit7zDVc1pcHLA6jWZY1EejzREPhPMp?cluster=devnet)
- Market #204360081220410 "Will the crypto fear index stay greedy for 16 minutes?" (960s) — PDA `5SU3PpNuavEPhJQycDEcjd98te9NSCRZVKwaTyak6Fds` — [create tx](https://solscan.io/tx/wfFTNLavk58GKvm7hJzphRR792tcrBnqrEJpdK7A1psowyAgCVG1rTi4zJjHkLLgE3ksbVJN88i91gfSgBeb3jX?cluster=devnet)
- Market #34980612184435 "Will BTC close above $110k tomorrow?" (86400s) — PDA `7ATkFPqsSmP1ZmyXdw3SpM5AdXY5hUbhE2gnRpG3X45o` — [create tx](https://solscan.io/tx/2i273Ccqdg51V1Z91ME24ggQ5J2kxuGMrd9hEw6NvdWcJkRVZ9reGge3Fdv1iTQ561GWq4gSCg4xdZBwpfKofqhZ?cluster=devnet)
- Market #91215074376111 "Will SOL flip ETH in market cap this week?" (86400s) — PDA `AnF7MfpyK2teP8ks6f5rDTUQqT69WS1tVUsRxFF3PyKh` — [create tx](https://solscan.io/tx/593A5NCfTHAQqycPMMFBFg4fi8rmKFVQH65m2k6jqa1yvaYV3Dwwuw6ENRg2PRoK3nbZByhE1c2shcBwxFPVqjK5?cluster=devnet)
- Market #244195185010303 "Will a spot crypto ETF see net inflows tomorrow?" (86400s) — PDA `5bun7uUfnSZfR1b2DYto8uS86cHi2hoRjrJpGoGRQSLa` — [create tx](https://solscan.io/tx/31tTvpX3oUhx3FEogiw6NyecTFGXCNCjYsZcozyFx5CW9Y9RVcM9zXx7v5aXeanuUf8B3BkSPLFxAjmmiUM4G28E?cluster=devnet)
- Seed liquidity: 10 mUSDC per market (90 mUSDC total)

## Copy rehearsal — 2026-12-02T00:16:10.093Z

- Market #267361431037972 "Will BTC close above $100k in the next 6 minutes?" (PDA `4vNpgkHkXBeATzsP6de3wwJHi6nR6ZAr68YM3pTLgTN`)
- Trader A (leader) FIRST buy, 5 mUSDC — expected out 8549956 micro YES (fee 100000 micro) — signature `3UmM9VuieRAxX2CDnFCv32XvWq2bycFTWzWVbh5r9RN6jKDj4uFBzzWyz2sejKfxcdHxYk8g5eqpwaAcZSkLdqBD` — [Solscan](https://solscan.io/tx/3UmM9VuieRAxX2CDnFCv32XvWq2bycFTWzWVbh5r9RN6jKDj4uFBzzWyz2sejKfxcdHxYk8g5eqpwaAcZSkLdqBD?cluster=devnet) — verified slot 528481727. (This trade ran in the first `rehearse-copy.ts` attempt, which then aborted on a script bug before the copy — the line was added here manually from the verified on-chain record. The run was repeated, hence the second A buy below.)
- Trader A (leader) bought YES with 5 mUSDC — expected out 6975662 micro YES (fee 100000 micro) — signature `51LJbDKMrQL5kHPqE6TFAWYKgh2149DQjgphY37GMty8kb56urcojGgboYucnyndaVWbBy6XKjGAEPDdiZWWJ9Hm` — [Solscan](https://solscan.io/tx/51LJbDKMrQL5kHPqE6TFAWYKgh2149DQjgphY37GMty8kb56urcojGgboYucnyndaVWbBy6XKjGAEPDdiZWWJ9Hm?cluster=devnet) — verified slot 528481898
- Trader B (follower) COPIED at 50% = 2.5 mUSDC (max/trade 5 mUSDC, max exposure 25 mUSDC) — expected out 3143424 micro YES (fee 50000 micro) — signature `2cj6hTHZzxjWqmayvqQkW394SAcAm94n7CVywMKeLN9EEDs4nDoXFKg9eRrgWW5VvDLNwkKUdVe84e9ibw3fZneo` — [Solscan](https://solscan.io/tx/2cj6hTHZzxjWqmayvqQkW394SAcAm94n7CVywMKeLN9EEDs4nDoXFKg9eRrgWW5VvDLNwkKUdVe84e9ibw3fZneo?cluster=devnet) — verified slot 528481918
- Each trade used its own fresh quote (official quoteSwap helper) immediately before sending; both signatures verified on-chain with the follower's own signature on the copy.

## Resolution + claims — 2026-12-02T00:22:44.337Z

- Market `4vNpgkHkXBeATzsP6de3wwJHi6nR6ZAr68YM3pTLgTN` resolved YES by the creator (builder) — signature `4QXCWZnvg1tzU9YpovBZTxysgepp3SJ9aeSowUb2QNW4Kir4LstdVzovXnKbAjNzZ3wzgbKpMt4rx1xMxCaxfu7M` — [Solscan](https://solscan.io/tx/4QXCWZnvg1tzU9YpovBZTxysgepp3SJ9aeSowUb2QNW4Kir4LstdVzovXnKbAjNzZ3wzgbKpMt4rx1xMxCaxfu7M?cluster=devnet) — verified slot 528483036
- Trader A claimed winnings — signature `4ZxgMJmdH9VY7uBuM5hXNP99mU2xKYGAMpSgvrRqj7xPGrLGTXMvM2NrSKharNXZsGdgDkRDTi8eTCzondtUQzQX` — [Solscan](https://solscan.io/tx/4ZxgMJmdH9VY7uBuM5hXNP99mU2xKYGAMpSgvrRqj7xPGrLGTXMvM2NrSKharNXZsGdgDkRDTi8eTCzondtUQzQX?cluster=devnet) — verified slot 528483052
- Trader B claimed winnings — signature `qD6TrHo5x9rfk6eQmANrGcvf71bNyKRamGpPmd2UCKSoAA5cbpLSFcLkYXepBSnj7VT7AmSh3GfcHPdvZwcpJbc` — [Solscan](https://solscan.io/tx/qD6TrHo5x9rfk6eQmANrGcvf71bNyKRamGpPmd2UCKSoAA5cbpLSFcLkYXepBSnj7VT7AmSh3GfcHPdvZwcpJbc?cluster=devnet) — verified slot 528483065
- Trader A mUSDC 990 -> 1005.523099 (claimed 15.5231); Trader B mUSDC 997.5 -> 1000.643262 (claimed 3.1433). 1 mUSDC per winning token.
- Extra market `B83TJK4yyDcGLWcv3H6itMijpww33dXEpWu8sKXJbGML` resolved NO (no demo positions) — signature `4CAg5ykNebJKTPz1rH9sL3TzkDRjGGdzoULuWA1ugEo3R79Eu8wuk6wdQ1Bru9oFP1p4sTKD2GoqEb8TCGzez5VD` — [Solscan](https://solscan.io/tx/4CAg5ykNebJKTPz1rH9sL3TzkDRjGGdzoULuWA1ugEo3R79Eu8wuk6wdQ1Bru9oFP1p4sTKD2GoqEb8TCGzez5VD?cluster=devnet) — verified slot 528483556

## Seeding the social layer — 2026-12-02 ~03:20 WAT

The 3 rehearsal trades, 2 claims and recomputed stats were recorded in
Supabase through the app's own server-verified routes (no direct writes to
the trades table): `POST /api/trades/record` (verifies each signature
on-chain first), `POST /api/claims/record`, `POST /api/stats/recompute`.

| Trader | Trades | Resolved | Correct | Realised P&L | ROI |
|---|---|---|---|---|---|
| A (2TLJmckm…) | 2 | 2 | 2 | +5,525,618 micro (+5.53 mUSDC) | +55.26% |
| B (77ePZVv9…) | 1 | 1 | 1 | +643,424 micro (+0.64 mUSDC) | +25.74% |

Positions after claiming: both zeroed balances, cost basis 0, claimed=true,
realised P&L as above. Accuracy is null for both until ≥5 resolved
predictions (minimum sample, by design).

Seeding fidelity note: the in-app claim payouts (15,525,618 / 3,143,424
micro) are computed from the trades' expected token out, while the on-chain
balance changes were 15,523,099 / 3,143,300 — deltas of 2,519 / 124 micro
from quote-vs-actual execution. The app records expected out for every
trade, live ones included, so the same gap applies to live trades.

Bug found by this seeding (fixed same session, commit `e4c8a4a0`):
`/api/stats/recompute` rebuilt positions from trades only and resurrected
claimed tokens — after the first recompute, A's position showed the full
15,525,618 balance again with realised P&L 0. Fixed with
`settleRebuiltPosition` in `src/lib/claims.ts` (claimed rows keep their
settlement: zero balances, realised P&L preserved; 2 new unit tests,
76/76 green), and the two position rows were repaired to the claim
settlements. Future recomputes preserve claimed settlements.

## QA verification round — effect on the demo wallets' figures (2026-12-02 ~03:40–03:55 WAT)

The audit fix batch's live devnet verification round traded with the DEMO
wallets (not throwaway wallets), so Trader A's public figures changed:
- A now has **6 trades** (2 original + 4 QA-round buys of 5 mUSDC each on
  markets #8407003223445, #229038059025531, #134024729579779,
  #49009518221096), **2 resolved markets, 1 correct**, realised
  **+525,618 micro (+0.53 mUSDC)**, total staked 30 mUSDC, **ROI +1.75%**.
  The drop from +5.53 mUSDC is the deliberate losing-only claim test
  (market #134024729579779: 5 mUSDC in, resolved NO, claimed 0, realised
  −5,000,000). Three QA markets are still unresolved (open YES positions of
  8,624,494 micro each).
- B now has **2 trades** (original copy + the item-4 copy on
  #49009518221096, still unresolved), 1/1 resolved, realised +643,424 micro
  (+0.64 mUSDC), ROI +12.9%.
- These are real, verified trades — the figures are honest, not a display
  bug. A stats recompute was re-run with SIWS sessions as A and B
  (2026-12-02 ~03:56 WAT) to bring the stats current after the round; the
  claimed positions survived recompute (A #267361431037972 still zeroed,
  claimed, +5,525,618; A #134024729579779 zeroed, claimed, −5,000,000).
- Demo implication: Trader A is no longer the clean "+55% forecaster" for
  the judge walkthrough — his record now includes the QA test trades. The
  10-step demo will create fresh markets and trades; do not delete the QA
  trades from the index to polish the numbers.

## 10-step judge demo verification — 2026-12-02 ~03:57–03:59 WAT (browser)

Walked all 10 steps live. **7 pass, 1 partial, 2 blocked — the demo as written
is NOT executable end-to-end in the browser.** Steps 1–5, 7, 10 pass; step 9
partial (B's profile shows 2 trades, but the WalletBar "Trader B" is a different
wallet so Portfolio shows no history; no copied-vs-original labels anywhere).
**Blocker 1:** no demo wallet in the browser holds devnet SOL — step 6 failed at
"Sign & swap" with the exact 0-SOL error, and step 8 had no pending opportunity
because step 6 never executed. The error's own remedy ("switch to a pre-funded
demo wallet") does not work — every wallet in the switcher is 0 SOL.
**Blocker 2:** WalletBar demo wallets are fresh per-browser keypairs, NOT the
profiled rehearsal wallets (in this run "Trader A" was CvMMJdMZ…, not
2TLJmckm…; "Trader B" was WAYtRG5…, not 77ePZVv9…), so browser trades would not
attribute to the Trader A/B profiles. **Needs a user decision:** a SOL top-up
path for browser wallets + a rewrite of JUDGE_DEMO.md to match the real wallet
model. Full per-step record in docs/JUDGE_DEMO.md.

## QA audit devnet verification round — 2026-12-02 ~04:50 WAT

All audit items 4–9 PASS live on devnet (scripts `scripts/audit-verify-round.ts` /
`scripts/audit-verify-round2.ts`; round 1 tripped on a verification-method
artifact — `copy_events` has no anon SELECT policy, so event state must be
checked via `GET /api/copy/opportunities`, not anon REST — and was re-run
clean in round 2). Devnet + mock USDC only.

| Audit item | Result | Evidence |
|---|---|---|
| 4 — full copy flow | PASS | Fresh 360s market #49009518221096; A bought YES 5 mUSDC, record 201 + copy event created (proposed 2,500,000); B copied 2.5 mUSDC, record 201, execute 200; exactly 1 follower trade row + 1 `executed` event |
| 5 — oversized copy | PASS | B swapped 4 mUSDC, execute with 4,000,000 → 400 "exceeds the proposed copy amount 2500000"; with max_per_trade lowered to 1,000,000, execute 2,500,000 → 400 "exceeds the max per trade"; event stayed pending, 0 trade rows for the oversized sig |
| 6 — non-swap tx to trades/record | PASS | Builder createMarket tx submitted as a swap → 400 "no swap instruction … (decoded: initialize_market, deposit_liquidity)", 0 rows |
| 7 — non-claim tx to claims/record | PASS | A's swap submitted as a claim → 400 "no claim_winnings instruction … (decoded: swap)", 0 rows |
| 8 — losing-only claim + recompute | PASS | Fresh market #134024729579779, A bought YES, resolved NO, claim recorded 201 `claimedMicro: 0`; position zeroed, realised −5,000,000, claimed=true; recompute 200, position unchanged |
| 9 — idempotent re-runs | PASS | Re-record B's copy trade → 200 `created:false`, still 1 row; re-execute the event → 409 "already been executed", still 1 executed event |
| 1 — burner funding | Known limitation, not re-tested | pm-AMM faucet dispenses 0 SOL; fresh burner cannot trade |
| 2 — market create + quotes | PASS (via item 4) | Fresh markets created + quoted live via official `quoteSwap` before each swap |
| 3 — YES/NO buys, two wallets | Previously verified | Original rehearsal (above) |

Fresh markets this round: #49009518221096 (item 4+9, copy executed),
#229038059025531 (item 5, event still pending — B holds 4 mUSDC YES unrecorded),
#134024729579779 (item 8, resolved NO, claimed 0), #8407003223445 (round-1 item 4,
aborted on the REST artifact, event left pending on an expired market). Spend:
builder 0.1112 SOL / 39.735 mUSDC (4 markets seeded); A 0.0045 SOL / 20.0 mUSDC;
B 0.0030 SOL / 6.5 mUSDC. Copy settings B→A now exist (created via the API
with B's SIWS session: 50% / 5 mUSDC max per trade / 25 mUSDC max exposure /
Crypto / enabled) — required for copy events to be created at all. Two orphan
pending copy events sit on expired/resolved markets (harmless; any execute
attempt would mark them expired).

## Claims table + seeding with SIWS auth (QA audit fixes, 2026-12-02)

The audit's Finding 8 fix is now in place: a `claims` table
(`supabase/migrations/0005_claims.sql`, applied 2026-12-02 — unique
signature, wallet, market, payout, slot) is written by
`POST /api/claims/record` before the position rows are settled, and
`POST /api/stats/recompute` consumes it, so a claimed market can never
hold tokens again even if its positions row was never marked claimed.
The two historical rehearsal claims were backfilled into `claims` with
their on-chain signatures/slots and the in-app payouts above (15,525,618 /
3,143,424 micro — the same values the positions table already records, so
any future rebuild reproduces the exact realised P&L 5,525,618 / 643,424).

The same audit batch (Finding 3) put SIWS auth on every wallet-owned
write endpoint, so the unauthenticated seeding used tonight no longer
works. Any future seeding must go through a SIWS session first:

1. Load the demo wallet keypair — never print or paste the secret.
   The scripts already do this: `loadKeypair(envName)` in
   `scripts/common.ts` reads a base58 secret from `.env.local`
   (e.g. `loadOrCreateKeypair("TRADER_A_SECRET")`).
2. `POST /api/auth/nonce` with `{ "walletAddress": "<address>" }` → `nonce`.
3. Sign the SIWS message with the keypair: `siwsMessage(walletAddress,
   nonce)` from `src/lib/auth/siws.ts`, Ed25519-signed
   (`nacl.sign.detached`, or `keypair.sign(message)`), base64-encoded.
   The message is exactly:
   `mirrormarkets wants you to sign in with your Solana account:\n<address>\n\nSign in to MirrorMarkets (Solana Devnet — play money only).\n\nNonce: <nonce>`.
4. `POST /api/auth/verify` with `{ "walletAddress", "nonce",
   "signature" }` → `{ "token" }` (JWT, 24h).
5. Call the record endpoints with `Authorization: Bearer <token>`:
   `POST /api/trades/record`, `POST /api/claims/record`,
   `POST /api/copy/execute`, `POST /api/stats/recompute`. The wallet in
   each body must be the session wallet (403 otherwise), and
   `/api/stats/recompute` derives the wallet from the session — a body
   `walletAddress` is ignored.
6. Do NOT re-run the original seeding against the live data: trades are
   unique by signature and claims by signature, so repeats return
   `created: false` — but the on-chain swaps/claims themselves would be
   new transactions spending real devnet funds if re-executed.

## Oracle settlement devnet demo — 2026-12-02 (PARTIAL: deploy + pause verified, market creation BLOCKED)

Wrapper program `CiE1Htbx1CobxFiSH5u8NrEEc2mKN47oUgjokkXRo3gM` (`anchor/target/deploy/mirrormarkets_settlement.so`, 304,808 bytes).

- **Deploy (devnet) — VERIFIED:** signature `3VUihApVGBegGHb1mBg21JTKskeTNzfe1RbHRQEYHphMa1FNewrW54QR3Wae6F6uFkyJ5LM6bq4x2ChwEbdkgQsh` — [Solscan](https://solscan.io/tx/3VUihApVGBegGHb1mBg21JTKskeTNzfe1RbHRQEYHphMa1FNewrW54QR3Wae6F6uFkyJ5LM6bq4x2ChwEbdkgQsh?cluster=devnet) — slot 528591459, err null. Program account: executable, owner `BPFLoaderUpgradeab1e11111111111111111111111`, id matches. (Note: plain `solana program deploy` panicked on the sandbox websocket/TPU client; `--use-rpc` worked.)
- **initialize_pause — VERIFIED:** signature `AhtuosY1UJJo7mQZUGJXSbUE7KMfsKaVrgdQXqvStf761E7cFnqjeAwtmwiFHzcEtoKaJiUfEbm8cuYQsX5t43x` — [Solscan](https://solscan.io/tx/AhtuosY1UJJo7mQZUGJXSbUE7KMfsKaVrgdQXqvStf761E7cFnqjeAwtmwiFHzcEtoKaJiUfEbm8cuYQsX5t43x?cluster=devnet) — slot 528591553, err null. Pause PDA `CoTdquZuMmk4jHLUMidRAwGkbn1CQLEF7iRssKWdo3H2`: `paused = false`, `pause_authority = FqbhAP1wSPRRtCpwrHYqcfGTkYdwUTt7kb2xytTNeGcZ` (builder).
- **Market creation — BLOCKED, deterministic (2 attempts, identical failure, nothing sent on-chain, no tx signature, no gas spent):** `createOracleMarket` (SOL/USD, operator Above, targets $68.78 / $76.02 vs live push price $72.3981, duration 360s) fails in simulation with `invalid program argument`. Program logs: pm-AMM `InitializeMarket` CPI → nested System Program `Transfer: \`from\` must not carry data` → pm-AMM fails → wrapper fails. Root cause: the wrapper's `MarketAuthority` PDA is a data-carrying account owned by the wrapper program, and the Solana System Program refuses to transfer lamports out of a data-carrying account — so it can never be the payer for pm-AMM `initialize_market`'s rent funding, despite the architecture doc's assumption that a PDA "can be both signer and payer in a CPI" (`docs/ORACLE_SETTLEMENT_ARCHITECTURE.md:128`). Fix needs a program change (e.g. creator pays rent directly / PDA holds no data / wrapper funds accounts by direct lamport moves) — not attempted here.
- **Consequences:** no oracle markets exist, so no trades, no settles, no claims, no sync-route results from this run. Oracle settlement is NOT operational. The Hermes pull path and the timeout-fallback path were not reached and remain unverified. Localnet Anchor integration tests could not run in this sandbox either (unconnected UDP sendto blocked), so this design flaw was never exercised before deploy.
- **Balances:** builder SOL 15.6386 → 14.0655 (deploy rent + fees), mUSDC 870.39 unchanged; Trader A / B untouched.

## Oracle settlement devnet demo — 2026-12-02 (FIXED + VERIFIED end to end, including live sync)

Wrapper program `CiE1Htbx1CobxFiSH5u8NrEEc2mKN47oUgjokkXRo3gM`, SOL/USD feed `ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d`, push account `7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE`. Operator Above, AtExpiry, window 3600s, staleness 300s, max_conf_bps 200, timeout 604800s, duration 360s. All amounts mock USDC (mUSDC), devnet only.

- **Program fix — VERIFIED:** the `Transfer: from must not carry data` failure from the previous run is fixed. `anchor/programs/mirrormarkets_settlement/src/instructions/create.rs`: `market_authority` is now a seeds-constrained `UncheckedAccount` (no `init`/`payer`/`space`, `/// CHECK:` doc) so the step-4 creator transfer creates/funds it as a plain system-owned, zero-data PDA that the System Program can debit inside pm-AMM `initialize_market`. `anchor/programs/mirrormarkets_settlement/src/state.rs`: the now-unused `MarketAuthority` struct + `LEN` removed. Two follow-on fixes found while running the demo: (1) the PDA also needs `mut` — without it the transfer CPI fails with `writable privilege escalated` (pm-AMM `initialize_market` takes `authority` writable); `settle.rs`/`claim_fees.rs` need no `mut` (their CPIs use the PDA as signer only — `resolve_market`'s signer is not writable). (2) `src/lib/predict/oracle.ts`: `decodeOracleConfigAccount` read snake_case keys, but the Anchor coder returns camelCase (`marketId`, `pythFeedId`, …) — live fetches threw `Buffer.from(undefined)`; the decoder now accepts both casings, with a new camelCase test in `tests/oracle.test.ts` and corrected comments in `src/lib/predict/oracle-idl.ts`.
- **Build + tests — GREEN:** `anchor build` (CARGO_BUILD_JOBS=1) clean apart from 8 pre-existing warnings; `cargo test --lib` 7/7; `npx vitest run` 181/181 (was 180 — one new camelCase decode test); `npx tsc --noEmit` clean; `npm run build` green. Regenerated IDL copied to `src/lib/predict/mirrormarkets_settlement.json` (no `MarketAuthority` account; `market_authority` now writable).
- **Upgrade deploy — VERIFIED:** signature `4qh3wjyzma4JECRgmEJgyhFvqJ65DU18qPvHRcQY4xW1wP6NkyZutJAp22doDagA4z4r1wFPza3scygYhbF2ZEuc` — [Solscan](https://solscan.io/tx/4qh3wjyzma4JECRgmEJgyhFvqJ65DU18qPvHRcQY4xW1wP6NkyZutJAp22doDagA4z4r1wFPza3scygYhbF2ZEuc?cluster=devnet). Program account: executable, owner `BPFLoaderUpgradeab1e11111111111111111111111`, same program ID. (The new binary was 160 bytes larger than the program-data allocation, so the deploy first needed `solana program extend <id> 10240`; the first upgrade attempt with the pre-`mut` binary, sig `4ep8HLiQDX93xe9aEnMAHVVPCeMvipUpEDoAQiSuGWPt21G3wBAXtCEXvgvLZcRmpjqDX4hWHLWbPnZATfgfm7zZ`, was superseded.) `initialize_pause` NOT re-run — pause PDA still exists and `paused = false` is proven by the pause-gated create/settle instructions succeeding. Builder keypair was derived to `/tmp` (mode 600) for the deploy and deleted afterwards.
- **YES market (expect YES) — CREATED + SETTLED YES:** market #166534357407595, PDA `J3ukEYGQoh1ZKoUctJE53Bu5agrjNkHP6wtj7SaV9y4y`, config `D1LVBskfFawFGrmu2bMCw7YNAqvo88KjJ5yktQLj8HDN`, authority `CJj5o3zkpu4q5RMn41CUUt9j85hadisiCRfHE7BsuZmi`, target $69.05 (`69050000` @ 6dp) vs live push $72.4997 at creation, expiry `1796198097`. Create sig `5F66kVhwftRHn8ok7s43tDFRVvdjcky25yuzwvg2pi3xW1xoE26x2VXxzm3i6qXjmT5uaY1VuQcQUHqS5GBwrF5` — [Solscan](https://solscan.io/tx/5F66kVhwftRHn8ok7s43tDFRVvdjcky25yuzwvg2pi3xW1xoE26x2VXxzm3i6qXjmT5uaY1VuQcQUHqS5GBwrF5?cluster=devnet) — slot 528594881.
- **NO market (expect NO) — CREATED + SETTLED NO:** market #158856991544400, PDA `3ez3oxZ11zD5GAZMumDsLU9ncaZuAm3zDQaE9mL51A9Z`, config `3qDB5FvYc8mwvm2EBx5HpHMA6YEicUyCrEqhjYvPWSeZ`, authority `7gNdqt3HUjSuLnXADVj7igSXxaK46Nn6kzzPeoEPqMAR`, target $76.29 (`76290000` @ 6dp) vs live push $72.6589 at creation, expiry `1796198170`. Create sig `7AfELbJJKLtDbKFguQg6fFmTZ4vgWeWgFXYmoixQuMhmwrJbfnKYbuEoDTh8y4ZZyb9YD3HVkhehCEr6WEV2vDF` — [Solscan](https://solscan.io/tx/7AfELbJJKLtDbKFguQg6fFmTZ4vgWeWgFXYmoixQuMhmwrJbfnKYbuEoDTh8y4ZZyb9YD3HVkhehCEr6WEV2vDF?cluster=devnet).
- **Seed liquidity (required — wrapper create does NOT seed):** a fresh pm-AMM market has zero reserves, so the first swaps failed `InsufficientLiquidity` (6004). Builder deposited 10 mUSDC per market via `depositLiquidity` (same as standard demo markets): YES-market `hsfnm6L2n186fxLWWC1hSMwtpgt2LkBqZW7k68sgUMh3cbnrmPXBvDTxFjWfZndzBJQvr9FPAtkC4MvLhUh8dJc` — [Solscan](https://solscan.io/tx/hsfnm6L2n186fxLWWC1hSMwtpgt2LkBqZW7k68sgUMh3cbnrmPXBvDTxFjWfZndzBJQvr9FPAtkC4MvLhUh8dJc?cluster=devnet) — slot 528595400; NO-market `39U8wUNVDkXbHmWwpQGi4Cvduu873YsuRjqyZRQTXykcxoYCdqNi1MJatqrNf1Vao1DzWFPX38XmTSFtF852HCpA` — [Solscan](https://solscan.io/tx/39U8wUNVDkXbHmWwpQGi4Cvduu873YsuRjqyZRQTXykcxoYCdqNi1MJatqrNf1Vao1DzWFPX38XmTSFtF852HCpA?cluster=devnet) — slot 528595410.
- **Trades (Trader A `2TLJmckmT2m47mZXVSMMkGpEy1fxFrKCYuGPkNzF4C1E`, YES 5 mUSDC each, `getTransaction` err null):** YES-market `5n3HPVbj8WiSf7YzZ16axcQiqdfoWdFWQUsrtzFzvvondfkm3cFXhFA79S1P9h5n7cwwryoGyeN12VSSr1n5YboX` — [Solscan](https://solscan.io/tx/5n3HPVbj8WiSf7YzZ16axcQiqdfoWdFWQUsrtzFzvvondfkm3cFXhFA79S1P9h5n7cwwryoGyeN12VSSr1n5YboX?cluster=devnet) — slot 528595429, received 8,611,197 micro YES (the SDK quote said 5,515,492 — the quote understated the fill; the token balance is the verified number). NO-market `2y2KnHLU8jn3qQqyGfFoH3axY75CBSFm6MDHs53vWS87kGiREKSMYFquNtATBoEPXVyZxLyzZ8vMz1nRYKm5S6Mh` — [Solscan](https://solscan.io/tx/2y2KnHLU8jn3qQqyGfFoH3axY75CBSFm6MDHs53vWS87kGiREKSMYFquNtATBoEPXVyZxLyzZ8vMz1nRYKm5S6Mh?cluster=devnet) — slot 528595449, quoted out 7,358,483 micro YES. Recorded via `POST /api/trades/record` (SIWS session): 201 both, trade IDs `a2e17937-c71c-4c66-bd06-ca6cc3e4fe88` and `b4f52ed1-2a99-4a8f-bfde-5cd19c7340a8`. A mUSDC 985.523099 → 975.523099.
- **Settles (direct wrapper `settle` with the SOL/USD PUSH account as `price_update`, no Hermes/VAA — the SDK's `settleOracleMarket` insists on a Hermes VAA, so the instruction was built directly):** YES-market settled YES — sig `2E2uMKyzjtaTHNkA3ieVQzs3kRZ5fsspBTx4hXyCuk5Q6kB7oi58h5VVsMXcAg6NowHidCmtBmuyuKjo6roS3igC` — [Solscan](https://solscan.io/tx/2E2uMKyzjtaTHNkA3ieVQzs3kRZ5fsspBTx4hXyCuk5Q6kB7oi58h5VVsMXcAg6NowHidCmtBmuyuKjo6roS3igC?cluster=devnet) — slot 528596485, err null, blockTime `1796198125`; final price $72.73 (`7273000121`, expo -8), publishTime `1796198114` (inside [expiry, expiry+3600]), `fallback: false`, pm-AMM `winningSide: 1`, `SettlementEvent` present in logs. NO-market settled NO — sig `2AsnvxybSDQAXKMK3N9eVLgvRfYFQXQ9C4p9t3t4wgvAV6c8evptovyDeoRFbGyGQxCv7W7ogsuFvLZG8mMm9ZoX` — [Solscan](https://solscan.io/tx/2AsnvxybSDQAXKMK3N9eVLgvRfYFQXQ9C4p9t3t4wgvAV6c8evptovyDeoRFbGyGQxCv7W7ogsuFvLZG8mMm9ZoX?cluster=devnet) — slot 528597000, err null; final price $72.7441 (`7274410346`, expo -8), publishTime `1796198243`, `fallback: false`, pm-AMM `winningSide: 2`, `SettlementEvent` decoded and verified (marketId `158856991544400`, outcome No, settler = builder). Both configs read back `status: settled` with matching `final_price`/`final_expo`/`final_publish_time`/`final_outcome`.
- **Settle attribution caveat (YES market):** the YES settle tx is signed by the builder wallet, but it was NOT sent by this run's settle script — the script's attempts failed first with `ObservationOutsideWindow` (6007, push `publishTime` predated expiry; AtExpiry needs an observation published at/after `end_ts`, and the push feed only updates when publishers push, so the settle had to wait for the next push inside the window) and then with `MarketAlreadyResolved` (6001) because the market was already settled by then. The successful YES settle landed between those attempts (slot 528596485, blockTime `1796198125`); its sender beyond "builder wallet" is not established in this run's logs. The NO settle WAS sent by this run's script.
- **Claims (Trader A):** YES-market (winning side) `5165LE5aq5ws8rQm9VpPWjLFeSEW1TGP3E7jquLiQR2mcjPpkkH61hKoaSYZC2tb86Mm7EYbmAMKHWtVAggHk2aK` — [Solscan](https://solscan.io/tx/5165LE5aq5ws8rQm9VpPWjLFeSEW1TGP3E7jquLiQR2mcjPpkkH61hKoaSYZC2tb86Mm7EYbmAMKHWtVAggHk2aK?cluster=devnet) — slot 528597096, err null, claimed **8.611197 mUSDC** (1 mUSDC per winning YES token). NO-market (losing side) `4dbyaJgvD26YztAtAtRSWFaib2gmpsAaxvHNKcF5vN9WCfSJmwJmZdEP3NPFWd6BEoEXYc4CLzsiD729tamkTMho` — [Solscan](https://solscan.io/tx/4dbyaJgvD26YztAtAtRSWFaib2gmpsAaxvHNKcF5vN9WCfSJmwJmZdEP3NPFWd6BEoEXYc4CLzsiD729tamkTMho?cluster=devnet) — slot 528597118, err null, claimed **0.000000 mUSDC** as expected. A mUSDC 975.523099 → 984.134296; A SOL 1.9908963 → 1.9939042 (ATA rent refunds on claim).
- **Sync route — VERIFIED LIVE (after redeploy):** the fix + demo were pushed (commit `5550c070`, remote HEAD verified, all blobs match) and Vercel auto-deployed. `POST https://mirrormarkets.vercel.app/api/markets/sync-oracle` now returns `{"synced":2,"settled":0,"marketIds":[158856991544400,166534357407595]}`. Supabase `oracle_markets` (ref `vbujjdfmpxicmspgwjgt`) now holds **2 rows**, both `status: settled` with on-chain-matching values: #166534357407595 outcome yes, observed 7273000121 expo -8, settle_slot 528596485, fallback false; #158856991544400 outcome no, observed 7274410346 expo -8, settle_slot 528597000, fallback false. The earlier 502 was the stale pre-fix decoder; it is resolved by the redeploy.
- **Balances (end of run):** builder SOL 13.215834325, mUSDC 850.39 (was 14.08595615 / 870.39 before the upgrade — deploy/extend fees + 20 mUSDC seed liquidity); A SOL 1.9939042, mUSDC 984.134296; B untouched (SOL 0.9969621, mUSDC 994.143262).
- **Still unverified:** the Hermes pull path (no Pyth API key exists) and the timeout-fallback path — out of scope for this run, as instructed. Oracle settlement IS now operational on-chain via the push path (create → trade → settle → claim all verified with real signatures above) and indexed live via the sync route.

## Video-demo markets — 2026-12-02T09:08:02.516Z

- Builder: `FqbhAP1wSPRRtCpwrHYqcfGTkYdwUTt7kb2xytTNeGcZ`
- Live SOL/USD push at creation: $72.7126 (15s old)
- Market #20657844745389 "Will SOL trade above $73 in the next 2 hours?" (7200s, expires 2026-12-02T11:07:55.000Z) — PDA `G6x4WV7zbVXwWQvXgGQ7ReqaNMbDy8KcyTAqbUQbXRZk` — [create tx](https://solscan.io/tx/4zmEVzsA98eqEbU6ivdrWwMVwbSssR66b19W2oaLv33FwZfr8s3PhHsNkcTAqA1EPz5TLGM5o97nuApyZJmkSiT6?cluster=devnet) — verified err null, status active via listMarkets
- Market #133803455405395 "Will BTC close above $100,000 in the next 2 hours?" (7200s, expires 2026-12-02T11:08:01.000Z) — PDA `44w46BVGbghVzehN2A6vW55UZb8nwae6ZxLQ8kMPzNtb` — [create tx](https://solscan.io/tx/sj9KnbPmNkkLq3RkULuDVdxcrs3FqKpVhUTaRpDjKUWL5vjEjw5iV4cpohj1uSqiRewKDLjgQsbEcYgKrBwcfdw?cluster=devnet) — verified err null, status active via listMarkets
- Seed liquidity: 10 mUSDC per market (20 mUSDC total)

## Video oracle market — 2026-12-02T09:41:58.921Z

- Market #159007109036723 "Will SOL/USD trade above $68.76 at expiry?" (oracle-settled, 1h)
- PDA `Ft6vvg6LfYMVZKwrqrLXXdPw5K6nrUJwdbvwEP2axmpn`, create sig `qdwum6xnWHDZoXccfdQD2aNoSV8VfDVNMq3AwAb421p1Nw8xbfaihr35PEtKzmZCKqr84DCTFA9MzYWwfJ88WZG`, deposit sig `5MqHTQwv4m9KL39GitbfNLYmNbjmApUNfpLQiLgHHrNUN1NbMyyaGDs1BLeguLFbzkLCipaGbPeSuvd3mbrCauWo` (10 mUSDC seed)
- SOL/USD push at creation: $72.3799, target $68.76, expected outcome YES
- Expiry: 2026-12-02T10:41:58.000Z
