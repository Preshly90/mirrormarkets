# MirrorMarkets

> **Don't just predict. Follow the people who get it right.**

Social prediction trading on Solana Devnet, built on the PREDICT pm-AMM. Discover
binary YES/NO markets, trade them with play-money mUSDC, follow forecasters, and
copy their trades — with your own wallet, your own signature, your own limits.

**Hackathon:** Solana Perps and Prediction Markets (deadline Tue 8 Dec 2026, 22:00 WAT).
**Network: Solana Devnet ONLY. All tokens are mock USDC (mUSDC) with no monetary value.**

## What it is (the wedge)

The hackathon's "What to build" lists social/copy trading under *"Consumer: social
and copy trading, markets inside the apps people already use"* and closes with
*"Pick one wedge and make it excellent."* MirrorMarkets IS that wedge: one thing,
done properly — follow a forecaster, copy their trades, verify everything on-chain.
No perps, no sprawl.

## How it works

1. **Discover** — real PREDICT markets from Devnet (trending / active / resolved),
   with live YES/NO probabilities, liquidity, and expiry countdowns.
2. **Trade** — buy YES or NO with mUSDC. Every quote comes from the official
   `quoteSwap`/`minOutput` helpers; every swap is a real Devnet transaction with a
   Solscan link. The 2% PREDICT swap fee is shown before you sign.
3. **Follow** — follow a trader; their verified trades appear in your Mirror Feed.
4. **Copy** — configure copy settings per trader (ratio, max per trade, max total
   exposure, min trade, categories, enabled/disabled). When a leader trades, you get
   a copy opportunity: `copyAmount = min(leaderAmount × ratio, maxPerTrade, remainingExposure)`.
   You review a **fresh quote**, then sign **your own** transaction. Manual approval
   only — no auto-copy, no server-held wallet, no fund movement between traders.
5. **Verify** — portfolios, leaderboards, and trader profiles are computed only from
   **verified on-chain trades**. Accuracy counts resolved markets only, and accuracy
   is never presented as profitability.

## The 10-step judge demo

`docs/JUDGE_DEMO.md` walks a judge through the full flow in one session: Try Demo
→ follow Trader A → configure 50% / 5 mUSDC / 25 mUSDC / Crypto / manual → Trader A
buys YES → Trader B sees the trade in the feed → B copies with a fresh quote and
their own signature → both transactions verified on Solscan → portfolio and
reputation update. Three demo wallets (A forecaster, B follower, C comparison)
switch from the WalletBar.

## Why the pm-AMM (not an order book, LMSR, or constant-product AMM)

- **Order book:** needs a counterparty on the other side of every trade. A new
  social market has no natural counterparty, so fills would be thin and copy trades
  would fail. The pm-AMM always quotes, so leader and follower trades both execute.
- **LMSR:** also always quotes, but its liquidity does not decay with time — near
  expiry it still quotes deep liquidity around prices that should converge to 0/1.
  The pm-AMM's effective liquidity decays as `L_eff = L0·√(T−t)`, so prices sharpen
  toward resolution — exactly what short-duration demo markets need.
- **Constant-product AMM:** has no notion of expiry or resolution, and its price
  curve does not converge to the binary outcome. The pm-AMM is purpose-built: the
  curve is the normal-CDF price function, liquidity decays with time, and resolution
  is first-class program state (`winningSide`) with a 1:1 claim.

Honest trade-offs: pre-existing PREDICT markets resolve at their creator's
discretion (markets created here settle by Pyth oracle price instead), and the
protocol has no external audit yet — both disclosed in-app and below. The 2% swap fee is
higher than a typical CP-AMM swap. For a Devnet social product these trade-offs are
acceptable; for mainnet they would need an audit first.
Full comparison: `ARCHITECTURE.md` §1.8.

## Real traction (on-chain only — no projections)

See `docs/TRACTION.md` for the running log with Solscan links.

| Metric | Value (2026-12-02) |
|---|---|
| Demo users (wallets funded) | 4 — builder + Trader A, B, C, each 1,000 mUSDC |
| Markets created | 9 (builder, 10 mUSDC seed each) |
| Trades | 3 — A bought 5 mUSDC twice, B copied 2.5 mUSDC at 50% with its own signature |
| Volume | 12.5 mUSDC |
| Resolved + claimed | Market #267361431037972 resolved YES; A claimed 15.5231 mUSDC, B claimed 3.1433 mUSDC |

**Blocker cleared 2026-12-02:** 20 devnet SOL was claimed for the builder wallet
(via [devnetfaucet.org](https://devnetfaucet.org)) and the rehearsal ran green —
all 20 transactions verified on-chain. Final balances: builder 15.7498 SOL /
910.125 mUSDC; A 2.0 / 1,005.52; B 1.0 / 1,000.64; C 1.0 / 1,000. The scripts
used: `npx tsx scripts/fund-from-builder.ts`,
`npx tsx scripts/create-demo-markets.ts`, `npx tsx scripts/rehearse-copy.ts`,
`npx tsx scripts/resolve-and-claim.ts`.

## Quick start

```bash
npm install
cp .env.example .env.local   # fill in Supabase when you have a project (optional)
npm run dev                  # http://localhost:3000
npm test                     # 593 tests in 45 files (units, copy engine, metrics, quotes, validation, claims, settings sync, oracle settlement panel, auth, trade ledger, settlement indexer, receipts, backfill, portfolio PnL, site cleanup, copy open positions)
npm run build
```

Supabase is **optional at runtime**: without credentials the app runs in chain-only
mode (trading works; follow/feed/copy-settings show an honest "not configured"
state). With a project, run `supabase/migrations/*.sql` and set
`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`,
`SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_JWT_SECRET`.

## Tech

Next.js 16 (App Router) · TypeScript · Tailwind v4 · `@pm-amm/sdk` 0.2.0 ·
`@solana/web3.js` 1.99 (single copy) · Supabase PostgreSQL + RLS · SIWS auth
(Ed25519 signature + single-use nonce) · Vitest.

Key invariants, enforced in code: raw micro-units only for `send.swap`
(`src/lib/predict/units.ts` is the single conversion layer); quotes only from the
official helpers (`src/lib/predict/quotes.ts`); batched RPC reads, polling ≥ 15s,
paused when the tab is hidden; the server records a trade only after verifying the
signature on-chain (`src/lib/predict/verify.ts`); copy events are idempotent
(one per leader-trade/follower pair).

## Known limitations (disclosed, not hidden)

- **Devnet demo — play money only.** All balances are mUSDC on Solana Devnet. They
  have no monetary value and can never be withdrawn or converted.
- **Resolution depends on the market.** Markets created here through /create-oracle
  settle by Pyth Network oracle price and no one can change the outcome; other
  PREDICT markets listed in Discover are resolved manually by their creator
  (or designated resolver) — check the badge on each market. There is no dispute
  process in this demo.
- **No external audit.** The PREDICT protocol documentation currently identifies the
  absence of an external audit. MirrorMarkets itself has not been audited. Do not use
  it with real funds. This application is a hackathon demonstration on Devnet only
  and is not mainnet-ready.

## What was built during the hackathon

Everything in this repo is new, built 2–8 Dec 2026 for the Solana Perps and
Prediction Markets hackathon (solo entry, London Precious / Preshly90). Open-source
components used and disclosed: PREDICT pm-AMM program + `@pm-amm/sdk`, Solana
web3.js, Supabase, Next.js, Tailwind. A custom Solana program was deployed for
this hackathon: the MirrorMarkets settlement wrapper (Anchor, Devnet program
`CiE1Htbx1CobxFiSH5u8NrEEc2mKN47oUgjokkXRo3gM`), which creates pm-AMM markets
with its PDA as authority and settles them by Pyth price via CPI into the
deployed PREDICT program's `resolve_market` (see `ARCHITECTURE.md` §1.7 and
`docs/ORACLE_SETTLEMENT_ARCHITECTURE.md`).

## Docs

- `ARCHITECTURE.md` — system architecture, DB schema + RLS, implementation checklist
- `docs/JUDGE_DEMO.md` — the 10-step judge demo
- `docs/TRACTION.md` — real on-chain traction log
- `SUBMISSION.md` — the hackathon submission text
