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

Full log with Solscan links: `docs/TRACTION.md`.

- **Users:** 4 demo wallets funded, 1,000 mUSDC each — builder
  `FqbhAP1wSPRRtCpwrHYqcfGTkYdwUTt7kb2xytTNeGcZ`, Trader A
  `2TLJmckmT2m47mZXVSMMkGpEy1fxFrKCYuGPkNzF4C1E`, Trader B
  `77ePZVv9oK3qwbBpzjRZPVCNXnbVRmhuEVjHZ8D2Wj6U`, Trader C
  `8uqtbGySpcgDNYQEo3xAWWB2HpM1g5cpY1EacJhGy4Ez`
- **Markets created:** 0 — blocked on devnet SOL (see below)
- **Trades:** 0 — same blocker
- **Volume:** 0 mUSDC

**Blocker (honest):** all four wallets hold 1,000 mUSDC but 0 SOL. The pm-AMM
faucet's SOL reserve is empty and the public RPC airdrop is closed (410 Gone), so
no transaction can pay fees until devnet SOL is claimed in a browser at
faucet.solana.com for the builder wallet first. The market-creation and swap
rehearsal scripts are ready (`scripts/create-demo-markets.ts`,
`scripts/rehearse-swap.ts`) and will produce real signatures the moment SOL lands.
Nothing in the traction log is projected or fabricated.

## Links

- GitHub repo: _(public repo link — to be added on push)_
- Live demo: _(Vercel URL — pending deployment; no credentials yet)_
- Pitch video (max 3 min): _(pending — to be recorded after the SOL blocker clears)_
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
- Supabase project not yet provisioned: social features (follow/feed/copy settings
  persistence) degrade gracefully to chain-only mode until credentials land.
- Live demo URL and pitch video pending (deployment credentials; SOL blocker for
  the rehearsal footage).
