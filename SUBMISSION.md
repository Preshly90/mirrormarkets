# MirrorMarkets — Hackathon Submission

**Hackathon:** Solana Perps and Prediction Markets
**Team:** solo — London Precious (Preshly90)
**Sponsor track:** PREDICT ($1,000 investment + Spark support to raise up to $25,000 on Backable)
**Network:** Solana Devnet only

## One sentence

Don't just predict. Follow the people who get it right.

## Product description

Prediction markets are only useful if you can find people whose predictions are
actually right — and right now there is no place on Solana to follow a forecaster
and copy their trades with your own wallet. MirrorMarkets is that place, on
Devnet, today.

MirrorMarkets is social prediction trading on the PREDICT pm-AMM: discover real
YES/NO markets, trade them with play-money mUSDC, follow forecasters, see their
verified trades in a feed, and copy those trades through your own independently
authorized transactions — with your own risk limits (copy ratio, max per trade,
max total exposure, min trade, categories, manual approval only). Portfolios,
leaderboards, and trader profiles are computed only from verified on-chain trades:
accuracy counts resolved markets only, and accuracy is never presented as
profitability.

## Features

- Discover real PREDICT Devnet markets (trending / active / resolved, categories,
  live probabilities, liquidity, expiry countdowns)
- Real YES/NO trading: official `quoteSwap`/`minOutput` quotes, real Devnet swaps,
  Solscan links, 2% fee shown before signing
- Trader profiles with verified-only performance (accuracy, realized P&L, ROI,
  resolved count) and "insufficient data" states for thin samples
- Follow / unfollow with a live Mirror Feed of verified trades
- Manual copy trading: per-trader settings, proposed amount from
  `min(leaderAmount × ratio, maxPerTrade, remainingExposure)`, fresh quote at
  review, follower signs their own transaction, idempotent copy events
- Portfolio (positions, exposure, realized/unrealized P&L, claimable winnings,
  copied vs original trades, tx history) and leaderboards (ROI, profit, accuracy,
  most resolved, most consistent — each with sample sizes)
- Try Demo: one-tap Devnet burner wallet, funded via the PREDICT faucet, labelled
  as test tokens with no monetary value; three demo wallets (A forecaster, B
  follower, C comparison) switchable from the WalletBar

## Why the pm-AMM

An order book needs a counterparty for every trade — a new social market has none,
so copy trades would fail to fill. LMSR always quotes but its liquidity does not
decay with time, so short-duration markets misprice near expiry. A constant-product
AMM has no expiry or resolution and its curve does not converge to the binary
outcome. The pm-AMM always quotes, its effective liquidity decays as
`L_eff = L0·√(T−t)` so prices sharpen toward resolution, and resolution is
first-class program state with a 1:1 claim. That is exactly what instant,
small copy trades on short-duration markets need. (Full comparison in
`ARCHITECTURE.md` §1.8.)

## Real traction (on-chain only)

Full log with Solscan links: `docs/TRACTION.md`. Verified 2026-12-02 ~01:24 WAT
(all 20 transactions confirmed on-chain via `getTransaction`, `err: null`).

- **Users:** 4 wallets funded — builder
  `FqbhAP1wSPRRtCpwrHYqcfGTkYdwUTt7kb2xytTNeGcZ` (20 devnet SOL claimed),
  Trader A `2TLJmckmT2m47mZXVSMMkGpEy1fxFrKCYuGPkNzF4C1E`, Trader B
  `77ePZVv9oK3qwbBpzjRZPVCNXnbVRmhuEVjHZ8D2Wj6U`, Trader C
  `8uqtbGySpcgDNYQEo3xAWWB2HpM1g5cpY1EacJhGy4Ez` (1 SOL + 1,000 mUSDC each)
- **Markets created:** 9 by the builder (10 mUSDC seed each), e.g. #267361431037972
  "BTC above $100k, 6 min", #219848775636803 "SOL outperforms BTC, 8 min"
- **Trades:** 3 on market #267361431037972 — Trader A bought 5 mUSDC of YES twice,
  Trader B copied 2.5 mUSDC at 50% with its own signature
- **Volume:** 12.5 mUSDC. Market #267361431037972 resolved YES by the builder;
  A claimed 15.5231 mUSDC, B claimed 3.1433 mUSDC. #219848775636803 resolved NO.
- **Live sync:** the deployed app's `POST /api/markets/sync` populated Supabase
  with 2,391 markets (243 active) on 2026-12-02 ~02:44 WAT, including all 9
  rehearsal markets.

Nothing in the traction log is projected or fabricated. The 9 rehearsal markets
have since expired (6–16 min durations); fresh short-duration markets will be
created for the judge demo.

## Links

- GitHub repo: https://github.com/Preshly90/mirrormarkets
- Live demo: https://mirrormarkets.vercel.app (deployed, Vercel Hobby)
- Pitch video (max 3 min): _(pending — to be recorded after the browser demo run)_
- Technical architecture: `ARCHITECTURE.md` in the repo

## What was built during the hackathon

Everything in this repo is new, built 2–8 Dec 2026 for this hackathon. Open-source
components used and disclosed: PREDICT pm-AMM program + `@pm-amm/sdk`, Solana
web3.js, Supabase, Next.js, Tailwind. No custom Solana program was deployed.

## Known limitations

- Devnet demo — play money only; mUSDC has no monetary value.
- Resolution is creator-controlled (no oracle, no dispute process).
- No external audit — neither PREDICT (per its own documentation) nor
  MirrorMarkets. Not mainnet-ready; do not use with real funds.
- Try Demo burner wallets receive 1,000 mUSDC from the faucet but 0 SOL, so a
  fresh burner cannot pay transaction fees until it gets devnet SOL. Judges
  get their own devnet SOL for the wallet address shown (faucet.solana.com
  or devnetfaucet.org, ~0.01 SOL is plenty); the trade panel warns plainly
  when a wallet has too little SOL. The WalletBar's Trader A/B/C entries are
  fresh per-browser wallets (not the profiled rehearsal wallets with the same
  names), and they also hold 0 SOL, so the trade panel's suggested remedy
  ("switch to a pre-funded demo wallet") does not resolve the block in the
  browser. A formal 10-step browser walkthrough on 2026-12-02 ~03:57 WAT
  confirmed steps 1–5, 7 and 10 pass but step 6 (leader trade) and step 8
  (copy) cannot run in the browser until a wallet holds devnet SOL. The
  on-chain copy flow itself is verified separately via scripts (see below).
- Rehearsal trades are seeded in Supabase (2026-12-02 ~03:20 WAT) from
  the verified on-chain log via the app's own verified-trades API, and the
  QA verification round added further real trades the same night: 8 trades
  total (Trader A ×6, Trader B ×2), 3 claims, stats recomputed. Trader A
  shows 1/2 resolved correct, +0.53 mUSDC realised (+1.75% ROI); Trader B
  1/1, +0.64 mUSDC (+12.9% ROI). (A's figures include the verification
  round's deliberate losing-only claim test: 5 mUSDC in, resolved NO,
  claimed 0.) Seeding fidelity note: in-app claim payouts are
  computed from the trades' expected token out (15,525,618 / 3,143,424
  micro), while the on-chain balance changes were 15,523,099 / 3,143,300 —
  deltas of 2,519 / 124 micro from quote-vs-actual execution, the same gap
  any live trade would show.
- **QA audit fixes (2026-12-02, all 9 findings):** operation-specific tx
  verification via the official PREDICT IDL (swap/claim instructions,
  market PDA, signer, amount, token-balance deltas); idempotent copy
  execution; SIWS auth on all write endpoints; copy events for buys only;
  server-side copy amount caps; chronological position ledger with pro-rata
  cost basis and per-market accuracy; zero-payout claim settlement; a
  `claims` ledger table so recomputes never resurrect claimed balances;
  atomic nonce consumption. 142/142 unit tests pass. Honest residual
  limits: the verifier does not prove fair pricing (quoted `expectedOut` is
  not equality-checked — on-chain accrual moves realised price), inspects
  top-level instructions only, and trusts the configured RPC for balances.
  Live devnet verification of the fixed paths PASSED 2026-12-02 ~03:50 WAT
  (see docs/TRACTION.md): full copy flow with exactly one follower trade +
  one executed event, oversized-copy rejection (both proposal and settings
  caps), non-swap/non-claim rejection with decoded-instruction errors,
  losing-only claim settling at 0 and surviving recompute, idempotent
  re-runs (created:false / 409, no duplicates).
- Beginner-friendly trade panel live since 2026-12-02 (plain-language errors,
  pre-flight SOL check, corrected average price, YES/NO explainers).
