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
YES/NO markets, create oracle-settled markets whose outcome is decided by Pyth
price, not by the creator, trade them with play-money mUSDC, follow forecasters, see their
verified trades in a feed, and copy those trades through your own independently
authorized transactions — with your own risk limits (copy ratio, max per trade,
max total exposure, min trade, categories, manual approval only). Portfolios,
leaderboards, and trader profiles are computed only from verified on-chain trades:
accuracy counts resolved markets only, and accuracy is never presented as
profitability. Every market MirrorMarkets creates is oracle-settled; markets
created elsewhere on PREDICT stay creator-resolved and are labelled as such in
the app.

## Features

- Discover real PREDICT Devnet markets (trending / active / resolved, categories,
  live probabilities, liquidity, expiry countdowns)
- Real YES/NO trading: official `quoteSwap`/`minOutput` quotes, real Devnet swaps,
  Solscan links, 2% fee shown before signing
- Oracle-settled market creation (the only way the app creates a market): a custom
  Anchor wrapper program (deployed on Devnet,
  `CiE1Htbx1CobxFiSH5u8NrEEc2mKN47oUgjokkXRo3gM`) creates the pm-AMM market with
  its own PDA as authority and settles it by Pyth Network price (SOL/USD push path
  live; BTC/ETH need a Hermes pull update). The creator cannot resolve the market
  by hand, the config is immutable once trading begins, and settlement is
  permissionless after expiry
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
  as test tokens with no monetary value. The WalletBar's Trader A/B/C entries
  provision fresh per-browser wallets — they are not the profiled rehearsal
  wallets Trader A/B/C, and they hold 0 SOL until funded from a faucet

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
- **Markets created (pre-wrapper, creator-resolved):** 9 by the builder (10 mUSDC seed each), e.g. #267361431037972
  "BTC above $100k, 6 min", #219848775636803 "SOL outperforms BTC, 8 min"
- **Trades:** 3 on market #267361431037972 — Trader A bought 5 mUSDC of YES twice,
  Trader B copied 2.5 mUSDC at 50% with its own signature
- **Volume:** 12.5 mUSDC. Market #267361431037972 resolved YES by the builder;
  A claimed 15.5231 mUSDC, B claimed 3.1433 mUSDC. #219848775636803 resolved NO.
- **Oracle markets created and settled (wrapper `CiE1Htbx1CobxFiSH5u8NrEEc2mKN47oUgjokkXRo3gM`):** 2 — #166534357407595 settled YES at $72.73 (settle tx `2E2uMKyzjtaTHNkA3ieVQzs3kRZ5fsspBTx4hXyCuk5Q6kB7oi58h5VVsMXcAg6NowHidCmtBmuyuKjo6roS3igC`, slot 528596485, `fallback: false`; Trader A claimed 8.611197 mUSDC) and #158856991544400 settled NO at $72.7441 (settle tx `2AsnvxybSDQAXKMK3N9eVLgvRfYFQXQ9C4p9t3t4wgvAV6c8evptovyDeoRFbGyGQxCv7W7ogsuFvLZG8mMm9ZoX`, slot 528597000; losing claim 0). Full log: `docs/TRACTION.md`.
- **Live sync:** the deployed app's `POST /api/markets/sync` populated Supabase
  with 2,391 markets (243 active) on 2026-12-02 ~02:44 WAT, including all 9
  rehearsal markets.

Nothing in the traction log is projected or fabricated. The 9 rehearsal markets
have since expired (6–16 min durations). For the judge demo, the judge creates
fresh oracle-settled markets through `/create-oracle` (step 9 of
`docs/JUDGE_DEMO.md`); the copy loop trades on pre-existing seeded Discover
markets, which are creator-resolved and are traded only, never created by the
judge.

## Links

- GitHub repo: https://github.com/Preshly90/mirrormarkets
- Live demo: https://mirrormarkets.vercel.app (deployed, Vercel Hobby)
- Pitch video (max 3 min): rebuilt and re-recorded 2026-12-04 (2:52.0, 1080p, narrated, 14 segments) — **uploaded to YouTube: https://youtu.be/CtR5SqZwcPk?si=ZAJSQ7z9ofv_wEHl**. Shows the current site with the Phase 2 upgrades and fresh on-chain activity run for the recording (new oracle market, leader trade, follower copying the already-open position — all verified on-chain).
- Technical architecture: `ARCHITECTURE.md` in the repo

## What was built during the hackathon

Everything in this repo is new, built 2–8 Dec 2026 for this hackathon. Open-source
components used and disclosed: PREDICT pm-AMM program + `@pm-amm/sdk`, Solana
web3.js, Supabase, Next.js, Tailwind. A custom Solana program was deployed for
this hackathon: the MirrorMarkets settlement wrapper (Anchor, Devnet program
`CiE1Htbx1CobxFiSH5u8NrEEc2mKN47oUgjokkXRo3gM`), which creates pm-AMM markets
with its PDA as authority and settles them by Pyth price via CPI into the
deployed PREDICT program's `resolve_market`. Source:
`anchor/programs/mirrormarkets_settlement`.

## Known limitations

- Devnet demo — play money only; mUSDC has no monetary value.
- Resolution: every market MirrorMarkets creates is oracle-settled by Pyth Network
  price (no creator resolution, no dispute process). Pre-existing and foreign
  PREDICT markets listed in Discover stay creator-resolved by protocol design —
  the app labels them "Creator resolves" and never presents them as
  oracle-settled.
- No external audit — neither PREDICT (per its own documentation) nor
  MirrorMarkets. Not mainnet-ready; do not use with real funds.
- Try Demo burner wallets receive 1,000 mUSDC from the faucet but 0 SOL, so a
  fresh burner cannot pay transaction fees until it gets devnet SOL.
  Connected wallets can claim the same 1,000 mUSDC in-app via the WalletBar's
  Claim button (once per hour); SOL still needs faucet.solana.com /
  devnetfaucet.org. Judges
  get their own devnet SOL for the wallet address shown (faucet.solana.com
  or devnetfaucet.org, ~0.01 SOL is plenty); the trade panel warns plainly
  when a wallet has too little SOL. The WalletBar's Trader A/B/C entries are
  fresh per-browser wallets (not the profiled rehearsal wallets with the same
  names), and they also hold 0 SOL, so the trade panel's suggested remedy
  ("switch to a pre-funded demo wallet") does not resolve the block in the
  browser. A formal 10-step browser walkthrough on 2026-12-02 ~03:57 WAT
  confirmed steps 1–5, 7 and 10 pass but step 6 (leader trade) and step 8
  (copy) cannot run in the browser until a wallet holds devnet SOL
  (superseded by the rewritten walkthrough in `docs/JUDGE_DEMO.md`,
  verification pending). The
  on-chain copy flow itself is verified separately via scripts (see below).
- Rehearsal trades are seeded in Supabase (2026-12-02 ~03:20 WAT) from
  the verified on-chain log via the app's own verified-trades API, and the
  QA verification round added further real trades the same night: 8 trades
  total (Trader A ×6, Trader B ×2), 3 claims, stats recomputed. As of
  2026-12-04 the live stats are: Trader A 11 trades, 4 resolved (2/4),
  −3.96 mUSDC realised (−7.2% ROI); Trader B 1/1, +0.64 mUSDC (+12.9%
  ROI). (A's figures include the verification round's deliberate
  losing-only claim test: 5 mUSDC in, resolved NO, claimed 0 — four
  resolved trades is a small sample, shown as it stands.) Seeding fidelity
  note: in-app claim payouts are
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
  atomic nonce consumption. 604/604 unit tests pass (45 files). Honest residual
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
