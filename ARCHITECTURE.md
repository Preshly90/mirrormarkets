# MirrorMarkets — System Architecture

> **Hackathon:** Solana Perps and Prediction Markets (deadline Tue 8 Dec 2026, 22:00 WAT; solo entry).
> **Product vision:** "Don't just predict. Follow the people who get it right."
> **Status:** this document is the Task 1 deliverable. It is the build contract for Tasks 2–6.
> **Network: Solana Devnet ONLY. All tokens are mock USDC (mUSDC) with no monetary value.**
>
> **Disclosures (also shown in-app, see §7):** markets MirrorMarkets creates settle
> by Pyth Network oracle price; pre-existing PREDICT markets resolve at the
> discretion of their creator — check the badge on each market. The PREDICT
> protocol documentation currently identifies the absence
> of an external audit. MirrorMarkets is a hackathon demo on Devnet. It is not audited and
> is not mainnet-ready.

## 0. Schedule (HARD plan, set by the user 2026-12-02)

| Date | Day | What happens |
|---|---|---|
| Wed 2 Dec | Build | M1 architecture + scaffold (DONE); M2 blockchain foundation + first real devnet swap |
| Thu 3 Dec | Build | M3 market interface (Discover + market detail + trading); M4 social layer (Supabase, profiles, follows, feed) |
| Fri 4 Dec | Build | M5 copy engine + analytics (leaderboard, portfolio) |
| **Sat 5 Dec** | **Build — END** | M6 polish + QA; M7 submission packaging (README, SUBMISSION.md, demo video, traction log). **BUILD COMPLETE by end of day.** |
| Sun 6 Dec | **NO BUILD** | User's other hackathon (Evergreen International, 2:00–11:00 PM WAT). Do not count on this day. |
| **Mon 7 Dec** | **AUDIT DAY** | Dedicated bug + vulnerability audit. NOT build time. Full pass: dependency audit, secret scan, RLS verification against the real Supabase policies, transaction validation (signatures verified before recording, unique tx signatures), copy-limit enforcement (ratio, per-trade cap, exposure cap, min trade, categories, disabled state), idempotency (no duplicate copy execution), quote correctness (quoteSwap/minOutput only, fresh quote at copy time), financial math (P&L, ROI, accuracy — verified against real devnet trades), devnet-only config, fresh-eyes re-run of the full 10-step judge demo. Fix what is found the same day. |
| **Tue 8 Dec** | **SUBMISSION DAY** | Everything submittable that morning: public repo, live demo URL, pitch video, README, real on-chain traction numbers. Deadline 22:00 WAT. |

**Scope rule if anything slips:** cut breadth before cutting the copy-trading core or
the audit day. Priority order: (1) working verifiable copy trading, (2) audit day
intact, (3) everything else.

---

## 1. Complete system architecture

### 1.1 What the product is

MirrorMarkets is a social prediction trading platform on Solana. Users discover binary
YES/NO prediction markets, trade them on the PREDICT pm-AMM, follow forecasters, see
their trades in a feed, and copy those trades through their own independently authorized
transactions. Every financial fact comes from the chain; Supabase is an indexed social
and application layer on top of it.

### 1.2 Architecture at a glance

```
┌─────────────────────────────────────────────────────────────────────┐
│                         USER (browser)                              │
│  Next.js App Router · React · Tailwind · shadcn/ui · dark navy UI  │
│  Wallet: burner wallet (devnet, localStorage) OR Phantom (devnet)  │
└──────────────┬───────────────────────────────┬──────────────────────┘
               │                               │
     on-chain reads/writes             social reads/writes
               │                               │
┌──────────────▼────────────────┐   ┌────────────▼───────────────────┐
│  PREDICT pm-AMM (Solana       │   │  Supabase PostgreSQL           │
│  Devnet)                      │   │  profiles · follows · markets  │
│  Program GV1FMGHRYBjQLagh...  │   │  trades · copy_settings ·      │
│  Collateral mUSDC             │   │  copy_events · user_stats      │
│  3WQ8hCqTNwjrh8WzE2XyoZo...   │   │  (+ auth_nonces)               │
│  RPC https://api.devnet       │   │  Row Level Security on all     │
│  .solana.com (rate-limited)   │   │  tables; service-role key only │
│  SDK @pm-amm/sdk 0.2.0        │   │  on the server                 │
└──────────────┬────────────────┘   └────────────┬───────────────────┘
               │                               │
               │        ┌──────────────────────┘
               │        │  verification bridge (server)
               │        │  Every trade recorded in Supabase is
               │        │  verified against the chain first:
               │        │  signature → getTransaction →
               │        │  confirm status + program + accounts.
               │        │  A signature that does not verify is
               │        │  never recorded. Tx signatures are
               │        │  unique in the DB (idempotency).
               ▼        ▼
┌─────────────────────────────────────────────────────────────────────┐
│  Next.js Route Handlers (server)                                    │
│  /api/auth/nonce · /api/auth/verify (SIWS) · /api/trades/record    │
│  /api/copy/opportunities · /api/copy/execute (validates, never     │
│  signs) · /api/stats/recompute · /api/faucet (proxy, rate-limited) │
│  Server owns: nonce issuance/verification, tx verification, RLS-   │
│  bypass writes via the service-role key, copy-event state machine. │
│  Server NEVER holds a user key and NEVER signs a follower trade.   │
└─────────────────────────────────────────────────────────────────────┘
```

### 1.3 Layers and responsibilities

| Layer | Location | Owns | Must never |
|---|---|---|---|
| Presentation | `src/app`, `src/components` | Pages, trade ticket, feed, copy modal, charts, loading/empty/error states | Call the chain or Supabase directly for writes; fabricate prices, balances or confirmations |
| Chain access | `src/lib/solana`, `src/lib/predict` | `PmAmmClient` (read-only + signing), official `pm-amm-helpers.ts` quotes, burner wallet, unit conversions, batched reads, polling | Hand-roll a quote; sign anything server-side for a user; use mainnet mint/RPC |
| Social API | `src/app/api/**` | SIWS auth, nonce verification, trade recording after on-chain verification, copy-opportunity evaluation, stats recompute | Trust frontend-claimed wallet ownership or trade outcomes |
| Data | Supabase PostgreSQL | Profiles, follows, indexed markets/trades, copy settings/events, cached stats | Be treated as the source of truth for money — the chain is |
| Deployment | Vercel | Static + serverless hosting, env vars | Ship a mainnet config or a secret |

### 1.4 Core data flows

**Discover (Task 2).** Client → `fetchAllMarkets(443)` (one batched RPC call) →
filter `endTs > now`, `!resolved`, exclude expired test markets → `marketState()` per
market (reserves rescaled to now) → YES price via `priceFromReserves` → list with
probability, volume (derived from reserves/`poolValue`), expiry. Poll every ≥15 s,
paused when `document.hidden`. No per-market RPC loop.

**Trade (Task 2).** User picks YES/NO + human amount → `quoteSwap(market, direction,
amountMicro)` (official helper, fee included) → `minOutput(quote)` (1% slippage) →
confirmation modal shows outcome, amount, expected output, 2% fee, slippage, min
output → user signs in their own wallet (burner or Phantom) → `send.swap` → await
`confirmed` → re-fetch market + balances → show signature + Solscan devnet link →
POST `/api/trades/record` with the signature → server verifies the tx on-chain, then
inserts the trade row (unique signature) and creates the feed event.

**Follow + feed (Task 3).** Wallet connects → SIWS: server issues a nonce, user signs
`MirrorMarkets sign-in: <nonce>`, server verifies with `tweetnacl` (Ed25519) and mints
a Supabase session bound to the wallet address → profile upsert (unique username) →
follow/unfollow via RLS-guarded writes (no self-follow, unique `(follower, following)`
pair) → feed reads trades of followed wallets, ordered by time, with Solscan links.

**Copy (Task 4).** Leader swap confirms → `/api/trades/record` inserts the trade and
creates one `copy_events` row per eligible follower (status `pending`, idempotency key
`leader_trade_id + follower_wallet`, unique) → follower opens the opportunity → server
re-validates (market live, not expired/resolved, follower balance, exposure, min size)
→ fresh `quoteSwap` at review time (never the leader's quote) → preview shows
`copyAmount = min(leaderAmount × ratio, maxPerTrade, remainingExposure)` → follower
signs their own swap → confirmation verified → `copy_events` → `executed` with the
follower's own signature. No server wallet, no unattended execution, ever.

**Analytics (Task 5).** Stats are recomputed server-side from verified trades +
on-chain market resolution (`winningSide`): accuracy counts only resolved markets;
P&L is realized on claim/sell, unrealized is mark-to-market at current YES/NO price;
ROI = realized P&L / total staked. Leaderboards rank only wallets with a minimum
sample (≥5 resolved predictions for accuracy boards) and always show sample size.
"Insufficient data" is a first-class display state, not a zero.

### 1.5 Trust and security model

- **Blockchain is authoritative for financial activity.** If Supabase and the chain
  disagree, the chain wins. Stats recompute from verified signatures.
- **Never trust the frontend for wallet ownership.** Every privileged write is gated
  by a server-verified SIWS signature (nonce, single-use, 10-minute expiry).
- **Never trust the frontend for trade outcomes.** A trade is recorded only after
  the server fetches the transaction and confirms: success status, the pm-AMM program
  as the invoked program, and the expected market + token accounts.
- **No server-held user keys.** The server cannot move anyone's funds. Copy trading is
  a *proposal* the follower authorizes, not an execution the server performs.
- **Devnet-only by construction.** Program ID, mint, RPC and cluster are constants,
  not env-configurable to mainnet. The mainnet USDC mint is never referenced in code.
- **Secrets:** only three server secrets exist (Supabase service-role key, SIWS signing
  secret if any, Vercel deployment token). None is ever shipped to the browser.

### 1.6 Hard constraints (user-specified, non-negotiable)

1. **Units.** `send.swap` / `send.redeemPair` take **raw 6-dp micro-units**; every
   other `send.*` call takes **human units**; `ix.*` builders always take raw units.
   One conversion layer (`src/lib/predict/units.ts`) with branded types
   (`MicroUsdc`, `HumanUsdc`) so the two cannot be mixed up, plus unit tests.
2. **Quotes.** Never quote from stale reserves. Every quote and every `minOutput`
   comes from the official `quoteSwap` / `minOutput` in `pm-amm-helpers.ts`
   (which rescales reserves to `now` via `marketState`). No hand-rolled pricing.
3. **RPC.** Devnet public RPC is rate-limited. All reads are batched
   (`fetchMarkets`, `getMultipleParsedAccounts`); polling is ≥15 s and pauses when
   the tab is hidden. A single shared `Connection` is used app-wide.
4. **Disclosure.** Resolution (oracle-settled for markets created here, creator-controlled for pre-existing PREDICT markets) and the absence of an external audit
   are disclosed visibly in-app (market detail + footer/about) and in the submission's
   known-limitations section. Nothing is presented as audited or mainnet-ready.

### 1.7 Why there is no custom Solana program

> **Superseded 2026-12-02:** the oracle settlement wrapper (Anchor program
> `CiE1Htbx1CobxFiSH5u8NrEEc2mKN47oUgjokkXRo3gM`,
> `anchor/programs/mirrormarkets_settlement`) is now deployed on Devnet — a
> user-approved exception to this section. The pm-AMM remains the only market
> execution engine; the wrapper creates pm-AMM markets with its PDA as authority
> and settles them by Pyth price via CPI into `resolve_market`. The rest of this
> section records the original Task 1 decision.

MirrorMarkets deploys **no custom on-chain program**. It integrates with PREDICT's
already-deployed pm-AMM program (`GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`)
exclusively through the official `@pm-amm/sdk` — the program is the market execution
engine, and the spec explicitly forbids building a replacement AMM. Tools for writing
and deploying custom programs (e.g. Solana Playground) are therefore not part of this
build; the only legitimate use of such a tool here would be as a scratch environment
to inspect or experiment with the already-deployed PREDICT program, and the SDK
remains the integration path. A judge reading this repo should expect exactly one
program interaction (the pm-AMM) and zero program deployments.

### 1.8 Why the pm-AMM — and why not an order book, LMSR, or constant-product AMM

This is a judged criterion for the PREDICT bounty, so the comparison is stated
plainly, as engineering rather than marketing.

- **Order book.** Needs a counterparty on the other side of every trade. A new
  social market (a forecaster's niche Crypto call, a 5-minute demo market) has no
  natural counterparty, so fills would be thin or absent and copy trades would
  fail to execute. The pm-AMM always quotes, so a leader's trade and a follower's
  copy both execute instantly.
- **LMSR (logarithmic market scoring rule).** Also always quotes, and is the
  classic prediction-market design. But LMSR prices depend on a liquidity
  parameter b that must be chosen per market, and its liquidity does not decay
  with time: near expiry, an LMSR with a fixed b still quotes deep liquidity
  around prices that should be converging to 0/1, which invites last-minute
  manipulation and makes short-duration markets (our demo format) mispriced.
  The pm-AMM's effective liquidity decays as `L_eff = L0·√(T−t)`, so prices
  sharpen toward resolution as expiry approaches — exactly the behaviour a
  short-duration demo market needs.
- **Constant-product AMM (x·y = k).** Works for two-asset swaps, but a
  prediction market is a zero-sum YES/NO pair whose total supply must stay
  consistent with the payout (1 mUSDC per winning token). A CP-AMM has no
  notion of expiry or resolution, and its price curve does not converge to the
  binary outcome; it also suffers impermanent-loss-style distortions when one
  side is heavily bought. The pm-AMM is purpose-built: the curve is the
  normal-CDF price function, liquidity decays with time, and resolution is a
  first-class program state (`winningSide`) with a 1:1 claim.
- **pm-AMM trade-offs (honest).** Resolution on the pm-AMM itself is creator-controlled (no oracle in the protocol); markets MirrorMarkets creates settle by Pyth oracle price through the wrapper instead — and the protocol has no external audit yet — both disclosed in-app and in the
  submission. The 2% swap fee is higher than a typical CP-AMM swap, and prices
  are quoted from stored reserves that must be rescaled to `now` (which is why
  quoting is done only through the official helpers). For a Devnet social
  product whose value is instant execution of small copy trades, those
  trade-offs are acceptable; for a mainnet product they would need an oracle
  and an audit first.

### 1.9 Traction is the judged metric (PREDICT bounty)

The PREDICT bounty judges **real, on-chain results, not plans or projections**:
number of users, volume transacted, number of markets created, number of trades.
MirrorMarkets is therefore built to *generate* traction, not to describe it:

- The demo script creates **short-duration markets** from the builder wallet
  and executes **real trades** through the app (leader + follower copies).
- The README and submission report the **real numbers** (users, volume, markets
  created, trades) with Solscan links to the actual transactions. No projected
  numbers are presented anywhere.
- Every trade the app records is verified on-chain first; the traction log
  (`docs/TRACTION.md`) is updated from real signatures only.

### 1.10 One-sentence narrative

> **Don't just predict. Follow the people who get it right.**

That sentence is the submission narrative and the landing-page tagline: the
product matters because prediction markets are only useful if you can find
people whose predictions are actually right — and right now there is no place
on Solana to follow a forecaster and copy their trades with your own wallet.
MirrorMarkets is that place, on Devnet, today.

### 1.11 The wedge

The hackathon's "What to build" lists social/copy trading under
"Consumer: social and copy trading, markets inside the apps people already use"
and closes with "Pick one wedge and make it excellent." MirrorMarkets IS that
wedge. Scope stays tight on it: social prediction trading and manual copy
trading on the pm-AMM. No perps, no other categories, no sprawl.

---

## 2. Proposed folder structure

```
solana-mirrormarkets/
├── ARCHITECTURE.md                 # this file (Task 1 deliverable)
├── README.md                       # submission README (Task 6)
├── SUBMISSION.md                   # product description, features, tx examples, limitations
├── package.json
├── next.config.ts
├── tailwind.config.ts
├── tsconfig.json
├── .env.example                    # every variable, no values
├── .env.local                      # NEVER committed (gitignored)
├── public/
│   └── logo.svg
├── supabase/
│   ├── migrations/
│   │   ├── 0001_profiles_follows.sql
│   │   ├── 0002_markets_trades.sql
│   │   ├── 0003_copy.sql
│   │   ├── 0004_user_stats.sql
│   │   └── 0005_auth_nonces.sql
│   └── seed.sql                    # demo traders for the judge walkthrough (devnet only)
├── scripts/
│   ├── devnet-smoke.ts             # faucet → create market → swap → verify (real devnet)
│   └── verify-tx.ts                # verify a signature on devnet (used by tests + QA)
├── src/
│   ├── app/
│   │   ├── layout.tsx              # providers, fonts, header/footer, disclaimer
│   │   ├── page.tsx                # Discover (Task 2)
│   │   ├── globals.css             # Tailwind + dark navy theme tokens
│   │   ├── market/[id]/page.tsx    # Market detail + trade ticket (Task 2)
│   │   ├── traders/page.tsx        # Leaderboard + trader directory (Task 5)
│   │   ├── traders/[wallet]/page.tsx # Public trader profile + history (Tasks 3+5)
│   │   ├── portfolio/page.tsx      # Portfolio: balances, positions, P&L, claims (Task 5)
│   │   ├── feed/page.tsx           # Activity feed (Task 3)
│   │   ├── copy/page.tsx           # Copy opportunities + history (Task 4)
│   │   ├── profile/page.tsx        # Own profile + username edit (Task 3)
│   │   ├── about/page.tsx          # Disclosures, how it works, limitations
│   │   └── api/
│   │       ├── auth/nonce/route.ts
│   │       ├── auth/verify/route.ts
│   │       ├── trades/record/route.ts
│   │       ├── copy/opportunities/route.ts
│   │       ├── copy/execute/route.ts   # validates + marks executed; never signs
│   │       ├── stats/recompute/route.ts
│   │       └── faucet/route.ts         # proxy to pm-AMM faucet (rate-limited)
│   ├── components/
│   │   ├── ui/                     # shadcn/ui: button, card, dialog, input, badge,
│   │   │                           #   tabs, skeleton, toast, select, switch, avatar
│   │   ├── MarketCard.tsx
│   │   ├── MarketChart.tsx         # price history from on-chain snapshots (no fake data)
│   │   ├── TradeTicket.tsx         # YES/NO controls + confirmation modal
│   │   ├── TradeConfirmation.tsx
│   │   ├── WalletBar.tsx           # burner / Phantom switcher + balances + demo accounts
│   │   ├── FollowButton.tsx
│   │   ├── FeedItem.tsx
│   │   ├── CopyConfigModal.tsx
│   │   ├── CopyPreview.tsx
│   │   ├── CopyOpportunityCard.tsx
│   │   ├── LeaderboardTable.tsx
│   │   ├── PortfolioSummary.tsx
│   │   ├── PositionRow.tsx
│   │   ├── StatCard.tsx
│   │   ├── Disclaimer.tsx          # devnet + creator-resolution + no-audit notice
│   │   └── EmptyState.tsx
│   ├── hooks/
│   │   ├── useBurnerWallet.ts      # official, copied verbatim (see §3)
│   │   ├── useMarkets.ts           # batched fetch, 15 s poll, visibility pause
│   │   ├── useMarket.ts            # single market + live price
│   │   ├── useBalances.ts          # SOL + mUSDC + YES/NO token balances
│   │   ├── useAuth.ts              # SIWS session
│   │   ├── useFeed.ts
│   │   ├── useCopyOpportunities.ts
│   │   └── useTraderStats.ts
│   ├── lib/
│   │   ├── predict/
│   │   │   ├── constants.ts        # PROGRAM_ID, mUSDC mint, RPC, cluster (devnet only)
│   │   │   ├── pm-amm-helpers.ts   # OFFICIAL, copied verbatim — quoteSwap/minOutput
│   │   │   ├── burner.ts           # OFFICIAL, copied verbatim
│   │   │   ├── client.ts           # readOnly + signing PmAmmClient factories
│   │   │   ├── units.ts            # MicroUsdc / HumanUsdc branded types + converters
│   │   │   ├── quotes.ts           # quote-for-trade wrapper (quoteSwap only)
│   │   │   ├── markets.ts          # fetch/filter/sort markets, status derivation
│   │   │   └── verify.ts           # verify a tx signature on-chain (server + client)
│   │   ├── solana/
│   │   │   ├── connection.ts       # single shared Connection
│   │   │   └── explorer.ts         # Solscan devnet URL builders
│   │   ├── supabase/
│   │   │   ├── client.ts           # browser client (anon key)
│   │   │   ├── server.ts           # server client (service-role, server only)
│   │   │   └── types.ts            # generated DB types (hand-written, kept in sync)
│   │   ├── auth/
│   │   │   └── siws.ts             # nonce message format + Ed25519 verify (tweetnacl)
│   │   ├── copy/
│   │   │   ├── engine.ts           # amount formula, eligibility evaluation
│   │   │   └── validation.ts       # balance/expiry/resolution/exposure checks
│   │   ├── analytics/
│   │   │   ├── metrics.ts          # accuracy, ROI, P&L, drawdown, consistency
│   │   │   └── leaderboard.ts      # ranking + minimum-sample gating
│   │   └── utils/
│   │       ├── format.ts           # mUSDC / price / time formatting
│   │       └── cn.ts               # classnames
│   └── tests/
│       ├── units.test.ts           # unit-boundary tests (Task: constraint 1)
│       ├── copy-engine.test.ts     # amount formula + eligibility matrix
│       ├── quotes.test.ts          # quoteSwap usage, minOutput math (no stale quotes)
│       └── analytics.test.ts       # metrics vs a fixed fixture of trades
└── docs/
    └── JUDGE_DEMO.md               # the 5-step copy-trading walkthrough (Task 6)
```

### Design tokens (dark premium financial UI)

- Foundation: near-black navy `#0A1128` / `#0B1220` panels, `#151D32` surfaces.
- Accent: restrained green `#22C55E` (YES / gains / primary actions); red `#EF4444`
  only for NO / losses; amber for warnings/expiry.
- Borders: `1px rgba(148,163,184,0.14)`. Radius `10px` cards, `8px` controls.
- Type: Inter (UI) + tabular numerals for prices/amounts; no gradients, no
  decorative animation; motion limited to state transitions.

---

## 3. Dependencies and compatibility risks

### 3.1 Dependency table (versions pinned at install time)

| Dependency | Version | Role | Notes |
|---|---|---|---|
| next | latest stable (create-next-app) | App Router, SSR, Route Handlers | Pin exact version in `package.json` after scaffold |
| react / react-dom | as required by Next | UI | — |
| typescript | ^5 | Strict TS (`strict: true`) | `verbatimModuleSyntax` on; no `any` in chain code |
| tailwindcss | v4 (via create-next-app) | Styling | Dark theme tokens in `globals.css` |
| @pm-amm/sdk | **0.2.0** | pm-AMM client + math | Peer deps must be a SINGLE copy (see risks) |
| @solana/web3.js | ^1.98 | Connection, Keypair, PublicKey | Single copy — two copies break `PublicKey instanceof` |
| @anchor-lang/core | ^1.0 | AnchorProvider, Wallet, BN | **CommonJS** — do not import under raw Node ESM; use bundler or `require()` in scripts |
| @solana/spl-token | ^0.4 | ATA helpers | — |
| bs58 | ^6 | Burner key export/import | — |
| @supabase/supabase-js | ^2 | Supabase client (browser anon + server service-role) | No credentials exist yet — env vars only (see §4) |
| tweetnacl | ^1.0 | Ed25519 signature verification (SIWS, server) | — |
| class-variance-authority, clsx, tailwind-merge | latest | shadcn/ui primitives | — |
| lucide-react | latest | Icons | — |
| @solana/wallet-adapter-base / -react / -react-ui / -wallets | latest | Phantom (devnet) connection | Optional alongside burner wallets; Phantom set to Devnet |
| vitest | latest | Unit tests (units, copy engine, analytics, quotes) | `npm test` |

### 3.2 Compatibility risks (and mitigations)

| # | Risk | Impact | Mitigation |
|---|---|---|---|
| R1 | `@anchor-lang/core` is CJS; `BN` import fails under raw Node ESM | Build/script crashes | All Node scripts are `.cjs` with `require()`; Next.js (bundler) path is the primary path |
| R2 | Two copies of `@solana/web3.js` | `PublicKey instanceof` fails, SDK breaks | Single install at root; `npm ls @solana/web3.js` in QA; no nested installs |
| R3 | Browser `Buffer` missing in plain bundlers | SDK fails at import | Next.js provides `Buffer`; keep the `polyfills.ts` pattern for any non-Next script |
| R4 | Devnet public RPC rate-limits (429) | Reads fail, UI stalls | Batched reads only (`fetchMarkets`, `getMultipleParsedAccounts`); ≥15 s polling; pause when tab hidden; one shared `Connection`; optional `NEXT_PUBLIC_SOLANA_RPC_URL` override |
| R5 | Same program ID on mainnet | A mainnet mint/RPC would move real money | Devnet constants are hard-coded, not env-configurable; mainnet USDC mint never appears in code; CI grep in QA |
| R6 | mUSDC vs real USDC confusion | Wrong mint = wrong money | Mint constant `3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ` in one file; UI labels "mUSDC — test token, no monetary value" everywhere |
| R7 | Stored reserves date from `lastAccrualTs` | Quotes over-promise +15–80%, swaps fail `SlippageExceeded (6007)` | **Only** `quoteSwap`/`minOutput` from the official helpers; a lint rule + code review gate forbids hand-rolled quotes; `marketState` recovers the curve position from stored reserves alone — `deposit_liquidity` leaves `lastAccrualTs` stale, which understated quotes after a standalone deposit (fixed 2026-12-02; regression tests in `tests/quotes.test.ts`) |
| R8 | `ix.swap` needs BOTH YES and NO ATAs | `AccountNotInitialized (3012)` | Use `send.swap` (auto-creates ATAs); if `ix.*` is ever used, prepend idempotent ATA creation for both |
| R9 | Resolution is manual, creator-controlled on pre-existing PREDICT markets; no oracle in the protocol; no external audit | A creator-resolved market can resolve arbitrarily; users may over-trust outcomes | Disclosed in-app (market detail + footer/about, incl. per-market badge) and in submission limitations; markets MirrorMarkets creates settle by Pyth oracle price instead; demo uses short-duration markets the builder resolves transparently |
| R10 | Devnet holds ~46 expired test markets | Discover page polluted with dead markets | Filter `endTs > now && !resolved` for Active; separate Recently Resolved list; `fetchAllMarkets(443)` for current layout only |
| R11 | Market names 1..64 bytes; durations >300 s (≥360 s with clock-skew margin — 300 s fails on-chain with InvalidDuration 6012, probed 2026-12-02); vault commit ≥60 s | Creation failures | Client-side validation before `createMarket`; server validates again |
| R12 | Burner key lives in `localStorage` | Anyone with DevTools access can take the play funds | Devnet-only by design; banner states it; never use the pattern for real funds; `reset()` available |
| R13 | Supabase project does not exist yet | Social/copy features cannot run live | Schema + RLS + all code ship env-driven; app degrades gracefully (on-chain trading works without Supabase; social features show a "connect Supabase" state) |
| R14 | Vercel credentials may not exist | No public URL | Build deploy-ready (`vercel.json`, env docs); deploy only if credentials allow; otherwise report as blocked |
| R15 | Faucet 1 claim/wallet/hour | Demo wallets can run dry mid-demo | Three pre-funded demo wallets (A/B/C) prepared in advance; faucet proxy rate-limited server-side |
| R16 | Copy-trade race: leader trade + follower quote minutes apart | Stale quote, slippage failure | Copy preview fetches a FRESH `quoteSwap` at review time; `minOutput` 1% slippage; quote expiry countdown in the UI |
| R17 | Tx verification was program-ID-only (any successful PREDICT tx could be recorded as any swap/claim with arbitrary metadata) | Corrupted trades, positions, copy events, reputation stats | **Fixed 2026-12-02 (QA audit Finding 2):** `verifyTransaction` now decodes instructions with Anchor's `BorshCoder` over the official `@pm-amm/sdk` IDL — swap requires the swap instruction for the submitted market PDA, matching signer/direction/`amount_in`, and pre/post token-balance deltas; claim requires `claim_winnings` for the exact PDA with matching burns/payout. Residual limits (documented in `verify.ts`): no fair-price proof (`expectedOutMicro` not equality-checked — on-chain accrual moves realised price), top-level instructions only, balances trust the configured RPC |
| R18 | Copy execution rejected the trade it just recorded (409 on duplicate signature); concurrent re-submits could double-report | Copy event stuck pending despite a successful on-chain swap; misleading error state | **Fixed 2026-12-02 (Finding 1):** `/api/copy/execute` is idempotent — an existing trade is reused only when all 7 fields match the event (wallet, market, side, `is_copy`, `leader_trade_id`, amount); any mismatch → 409; the conditional event update is checked (409 if no row updated) |
| R19 | Write endpoints accepted a wallet address from the request body with no session check | Impersonated submissions, event-ownership bypass, endpoint abuse | **Fixed 2026-12-02 (Finding 3):** `requireSession` + wallet-match on `/api/trades/record`, `/api/claims/record`, `/api/copy/execute` (session must equal the event's follower), `/api/stats/recompute` (wallet derived from the session); all browser callers send `Authorization: Bearer <SIWS JWT>` |
| R20 | ROI / realised P&L mixed units (sell `amount_micro` is tokens, not USDC) and accuracy counted every fill as a prediction | Wrong ROI/P&L for sellers; inflated resolved counts (Trader A showed 2 for 1 market) | **Fixed 2026-12-02 (Finding 6):** chronological position ledger (`src/lib/analytics/ledger.ts`) — buys add tokens + USDC cost, sells realise pro-rata cost basis, resolution values winning tokens at 1 mUSDC; ROI denominator = USDC deployed only; accuracy is per-market (Trader A now 1 resolved prediction for 1 market) |
| R21 | Recompute rebuilt positions from trades only, resurrecting claimed balances; losing-only claims never settled | Claimed positions reappearing as open/claimable; losing positions lingering after burn | **Fixed 2026-12-02 (Findings 7+8):** `claims` table (migration `0005_claims.sql`: unique signature, wallet, market, payout, slot) written by `/api/claims/record`; zero-payout settlements now settle losing-only rows; `/api/stats/recompute` replays claims and preserves settlements (`settleRebuiltPosition` / `settleRebuiltPositionWithClaim`) |

---

## 4. Required environment variables

| Variable | Scope | Required | Purpose |
|---|---|---|---|
| `NEXT_PUBLIC_SOLANA_RPC_URL` | public | No (default `https://api.devnet.solana.com`) | Devnet RPC endpoint (override only to another **devnet** endpoint) |
| `NEXT_PUBLIC_SOLANA_CLUSTER` | public | No (default `devnet`) | Must remain `devnet`; the app refuses to start with any other value |
| `NEXT_PUBLIC_PREDICT_PROGRAM_ID` | public | No (default `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`) | pm-AMM program (same on devnet/mainnet — mint + RPC pin it to devnet) |
| `NEXT_PUBLIC_MUSDC_MINT` | public | No (default `3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ`) | Mock USDC mint, 6 decimals |
| `NEXT_PUBLIC_SUPABASE_URL` | public | Yes, for social features | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | public | Yes, for social features | Supabase anon (public) key — safe for the browser, RLS enforced |
| `SUPABASE_SERVICE_ROLE_KEY` | server only | Yes, for social features | Bypasses RLS; **never** exposed to the browser; used only in Route Handlers |
| `SIWS_NONCE_TTL_SECONDS` | server | No (default `600`) | SIWS nonce expiry |
| `BUILDER_WALLET_SECRET` | server only | No (demo market creation only) | Base58 secret of the builder wallet that creates demo markets; devnet only; never committed |
| `NEXT_PUBLIC_APP_URL` | public | No | Canonical app URL for metadata/links |

`.env.example` documents every variable with no values. `.env.local` is gitignored.
A startup guard (`src/lib/config.ts`) throws a clear error if a required Supabase
variable is missing when a social feature is used, and the UI shows a graceful
"social features unavailable — Supabase not configured" state instead of crashing.

---

## 5. Database schema (Supabase PostgreSQL + RLS)

Ten tables, per the canonical spec plus the audit-driven `claims` ledger (2026-12-02). Money is always stored in **raw micro-units**
(`bigint`, 6 decimals) with a human-readable mirror where useful. The chain is the
source of truth; these tables index verified chain activity plus social data.

**Identity model.** Wallet auth is SIWS (Sign-In With Solana). On first verified
sign-in the server mints a Supabase session JWT (signed with `SUPABASE_JWT_SECRET`,
`sub` = the wallet's deterministic UUID) so RLS can use `auth.uid()`. The UUID is
`uuidv5(<fixed namespace>, wallet_address)` — deterministic, so the server never
needs a lookup to know who a wallet is. Every table that belongs to a user keys off
`profiles.id` (UUID) and denormalizes `wallet_address` (base58 text) for readability.

```sql
-- 0000_extensions.sql
create extension if not exists "pgcrypto";   -- gen_random_uuid(), digest()

-- 0001_profiles.sql
create table public.profiles (
  id uuid primary key,                        -- uuidv5(namespace, wallet_address)
  wallet_address text not null unique,        -- base58 Solana pubkey
  username citext unique,                     -- unique, case-insensitive; null until set
  display_name text,
  bio text check (char_length(bio) <= 280),
  avatar_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index profiles_username_idx on public.profiles (username);

-- 0002_follows.sql
create table public.follows (
  id uuid primary key default gen_random_uuid(),
  follower_id uuid not null references public.profiles(id) on delete cascade,
  following_id uuid not null references public.profiles(id) on delete cascade,
  follower_wallet text not null,
  following_wallet text not null,
  created_at timestamptz not null default now(),
  constraint follows_no_self check (follower_id <> following_id),
  constraint follows_unique unique (follower_id, following_id)
);
create index follows_follower_idx on public.follows (follower_id);
create index follows_following_idx on public.follows (following_id);

-- 0003_markets.sql  (indexed from chain; server sync only)
create table public.markets (
  market_id bigint primary key,               -- on-chain numeric market id
  market_pda text not null unique,
  name text not null,
  authority text not null,                    -- creator / resolver wallet
  category text not null default 'Crypto',    -- Crypto | Sports | Politics | Tech | Other
  end_ts timestamptz not null,
  resolved boolean not null default false,
  winning_side smallint not null default 0,   -- 0 unresolved, 1 YES, 2 NO
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index markets_active_idx on public.markets (end_ts) where not resolved;

-- 0004_trades.sql  (only verified on-chain trades, inserted by the server)
create table public.trades (
  id uuid primary key default gen_random_uuid(),
  signature text not null unique,             -- Solana tx signature (idempotency)
  wallet_id uuid not null references public.profiles(id) on delete cascade,
  wallet_address text not null,
  market_id bigint not null references public.markets(market_id),
  side text not null check (side in ('yes','no')),
  direction text not null,                    -- usdcToYes | usdcToNo | yesToUsdc | ...
  amount_micro bigint not null check (amount_micro > 0),   -- raw 6-dp input
  expected_out_micro bigint,
  fee_micro bigint,                           -- 2% PREDICT fee on the USDC leg
  price_bps integer,                          -- execution price in bps
  status text not null default 'confirmed' check (status in ('confirmed','failed')),
  slot bigint,
  is_copy boolean not null default false,     -- true if executed as a copy
  leader_trade_id uuid references public.trades(id),
  created_at timestamptz not null default now()
);
create index trades_wallet_idx on public.trades (wallet_id, created_at desc);
create index trades_market_idx on public.trades (market_id, created_at desc);

-- 0005_copy_settings.sql
create table public.copy_settings (
  id uuid primary key default gen_random_uuid(),
  follower_id uuid not null references public.profiles(id) on delete cascade,
  leader_id uuid not null references public.profiles(id) on delete cascade,
  follower_wallet text not null,
  leader_wallet text not null,
  copy_ratio_bps integer not null default 5000 check (copy_ratio_bps between 0 and 10000),
  max_per_trade_micro bigint not null default 5000000,   -- 5 mUSDC
  max_exposure_micro bigint not null default 25000000,   -- 25 mUSDC
  min_trade_micro bigint not null default 100000,         -- 0.1 mUSDC
  categories text[] not null default '{Crypto}',
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint copy_settings_unique unique (follower_id, leader_id),
  constraint copy_settings_no_self check (follower_id <> leader_id)
);

-- 0006_copy_events.sql
create table public.copy_events (
  id uuid primary key default gen_random_uuid(),
  leader_trade_id uuid not null references public.trades(id),
  follower_id uuid not null references public.profiles(id) on delete cascade,
  leader_id uuid not null references public.profiles(id) on delete cascade,
  market_id bigint not null references public.markets(market_id),
  proposed_amount_micro bigint not null,
  executed_amount_micro bigint,
  follower_signature text unique,            -- follower's own tx; unique when set
  status text not null default 'pending'
    check (status in ('pending','approved','executed','failed','expired','rejected')),
  idempotency_key text not null unique,       -- leader_trade_id || ':' || follower_id
  failure_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint copy_events_unique unique (leader_trade_id, follower_id)
);
create index copy_events_follower_idx on public.copy_events (follower_id, created_at desc);
create index copy_events_pending_idx on public.copy_events (follower_id) where status = 'pending';

-- 0007_positions.sql  (derived from verified trades + on-chain balances)
create table public.positions (
  id uuid primary key default gen_random_uuid(),
  wallet_id uuid not null references public.profiles(id) on delete cascade,
  wallet_address text not null,
  market_id bigint not null references public.markets(market_id),
  side text not null check (side in ('yes','no')),
  yes_balance_micro bigint not null default 0,
  no_balance_micro bigint not null default 0,
  cost_basis_micro bigint not null default 0,
  avg_entry_price_bps integer,
  realized_pnl_micro bigint not null default 0,
  claimed boolean not null default false,
  updated_at timestamptz not null default now(),
  constraint positions_unique unique (wallet_id, market_id, side)
);
create index positions_wallet_idx on public.positions (wallet_id);

-- 0008_user_stats.sql  (server-recomputed cache; never hand-edited)
create table public.user_stats (
  wallet_id uuid primary key references public.profiles(id) on delete cascade,
  wallet_address text not null unique,
  resolved_count integer not null default 0,
  correct_count integer not null default 0,
  accuracy_bps integer,                       -- null until resolved_count >= 5
  realized_pnl_micro bigint not null default 0,
  total_staked_micro bigint not null default 0,
  roi_bps integer,                            -- null until total_staked > 0
  avg_position_micro bigint not null default 0,
  max_drawdown_bps integer,
  trades_count integer not null default 0,
  by_category jsonb not null default '{}',     -- {Crypto:{resolved,correct,pnl_micro},...}
  window_7d jsonb not null default '{}',
  window_30d jsonb not null default '{}',
  window_90d jsonb not null default '{}',
  sample_sufficient boolean not null default false,
  updated_at timestamptz not null default now()
);

-- 0009_auth_nonces.sql  (SIWS nonces; server only)
create table public.auth_nonces (
  id uuid primary key default gen_random_uuid(),
  wallet_address text not null,
  nonce text not null unique,
  expires_at timestamptz not null,
  used boolean not null default false,
  created_at timestamptz not null default now()
);
create index auth_nonces_wallet_idx on public.auth_nonces (wallet_address);

-- 0010_claims.sql  (QA audit Finding 8, 2026-12-02: verified-claim ledger so
-- recomputes never resurrect claimed balances; written by /api/claims/record)
create table public.claims (
  id uuid primary key default gen_random_uuid(),
  signature text not null unique,        -- claimWinnings tx signature
  wallet_id uuid not null references public.profiles(id) on delete cascade,
  wallet_address text not null,
  market_id bigint not null references public.markets(market_id),
  payout_micro bigint not null default 0 check (payout_micro >= 0), -- mUSDC paid (0 for losing-only claims)
  slot bigint,
  created_at timestamptz not null default now()
);
create index claims_wallet_idx on public.claims (wallet_id, market_id);
create index claims_signature_idx on public.claims (signature);
alter table public.claims enable row level security;
create policy "claims read" on public.claims for select using (true);
```

### RLS policies (all tables: `alter table … enable row level security`)

```sql
-- profiles: public read; only the owner can insert/update their own row.
create policy "profiles read" on public.profiles for select using (true);
create policy "profiles self insert" on public.profiles for insert
  with check (auth.uid() = id);
create policy "profiles self update" on public.profiles for update
  using (auth.uid() = id) with check (auth.uid() = id);

-- follows: public read; insert/delete only by the follower; no self-follow (also a CHECK).
create policy "follows read" on public.follows for select using (true);
create policy "follows self insert" on public.follows for insert
  with check (auth.uid() = follower_id);
create policy "follows self delete" on public.follows for delete
  using (auth.uid() = follower_id);

-- markets: public read; writes are service-role only (no user policy for insert/update).
create policy "markets read" on public.markets for select using (true);

-- trades: public read; inserts are service-role only (server verifies the tx first).
create policy "trades read" on public.trades for select using (true);

-- copy_settings: owner read/write only (follower sees their own settings).
create policy "copy_settings owner" on public.copy_settings for all
  using (auth.uid() = follower_id) with check (auth.uid() = follower_id);

-- copy_events: follower and leader can read their own events; writes are service-role only.
create policy "copy_events read" on public.copy_events for select
  using (auth.uid() = follower_id or auth.uid() = leader_id);

-- positions: public read (portfolio transparency); writes are service-role only.
create policy "positions read" on public.positions for select using (true);

-- user_stats: public read; writes are service-role only.
create policy "user_stats read" on public.user_stats for select using (true);

-- auth_nonces: no user access at all (service-role only; no policies = deny by default).

-- claims: public read; writes are service-role only (server verifies the claim tx first).
create policy "claims read" on public.claims for select using (true);
```

### Integrity rules enforced in the DB (not just the app)

- Unique `trades.signature` → a transaction can never be recorded twice.
- Unique `(leader_trade_id, follower_id)` + unique `idempotency_key` on
  `copy_events` → a leader trade can never spawn two copy executions for one follower.
- Unique `(follower_id, following_id)` + `follower_id <> following_id` on `follows`.
- Unique `username` (citext) and unique `wallet_address` on `profiles`.
- `updated_at` maintained by a `BEFORE UPDATE` trigger on profiles, markets,
  copy_settings, copy_events, positions, user_stats.
- Follower/following counts are derived (`select count(*) from follows …`), never
  stored — no drift.

---

## 6. Implementation checklist (ordered by priority)

### Milestone M0 — Foundation (Task 1) ✅ DONE 2026-12-02

- [x] Read hackathon kit, llms.txt, SDK README, burner README, reference app layout
- [x] `ARCHITECTURE.md` (this file)
- [x] Scaffold Next.js App Router + TS + Tailwind + shadcn/ui
- [x] Install deps; verify a single copy of `@solana/web3.js` (1.99.0, deduped)
- [x] Copy official `pm-amm-helpers.ts`, `burner.ts`, `useBurnerWallet.ts` verbatim
- [x] `src/lib/predict/units.ts` + unit tests (MicroUsdc vs HumanUsdc)
- [x] `.env.example`, `.gitignore` (never commit `.env.local` or wallet secrets)
- [x] **Gate:** `npm run build` passes; `tsc --noEmit` clean

### Milestone M1 — Blockchain foundation (P0) ✅ DONE except the live-swap gate

- [x] Shared `Connection`, devnet-only constants, config guard
- [x] Read-only client + `fetchAllMarkets(443)` with expired-market filtering
- [x] `marketState` / `quoteSwap` / `minOutput` wrappers (official helpers only)
- [x] `useMarkets` hook: batched reads, ≥15 s poll, visibility pause
- [x] Devnet smoke script: faucet → create short-duration market → swap → verify tx
      (`scripts/rehearse-swap.ts`, `scripts/create-demo-markets.ts`, `scripts/fund-demo-wallets.ts`)
- [ ] **Gate:** at least one REAL devnet swap signature recorded with Solscan link
      — **BLOCKED 2026-12-02: 0 SOL on all four wallets** (pm-AMM faucet SOL reserve
      empty; public RPC airdrop 410 Gone). Needs a browser/human claim at
      faucet.solana.com for the builder wallet first. Scripts are ready to run the
      moment SOL lands.

### Milestone M2 — Market interface (Task 2, P0) ✅ DONE (on-chain verification pending SOL)

- [x] Landing page: branding, trending markets, featured traders, live activity,
      prominent **Try Demo** button (provisions burner wallet, shows address +
      mUSDC balance, "test tokens — no monetary value" label)
- [x] Discover page: trending / active / recently resolved, categories, probability,
      volume, expiry countdowns, top forecasters, most copied, recent activity
- [x] Market detail: question, YES/NO probabilities, chart, liquidity, resolution
      authority + rules, expiry countdown, YES/NO trade controls, disclaimer
- [x] Trade confirmation modal: outcome, amount, expected output, 2% fee, slippage,
      min output, wallet authorization, signature + Solscan link on success
- [x] Error handling: insufficient balance, failed tx, expired/resolved market, stale quote
- [x] **Gate (build part):** `npm run build` + `tsc` clean; `/`, `/discover`, `/copy`,
      `/leaderboard` serve 200 (verified 2026-12-02). A user discovering a market and
      buying YES/NO with the tx verifying on Solscan is pending the SOL blocker.

### Milestone M3 — Social layer (Task 3, P0) ✅ DONE in code; live run pending Supabase

- [x] Supabase migrations 0001–0009 written (NOT applied — no project/credentials yet)
- [x] SIWS auth: nonce issue → sign → server verify (tweetnacl) → session JWT
- [x] Profiles: create, unique username, edit own only, public trader pages
- [x] Follow/unfollow + counts; feed from followed traders' verified trades
- [x] `/api/trades/record`: server verifies signature on-chain before insert
- [ ] **Gate:** Alice/Bob live test — pending a real Supabase project + devnet SOL.
      The 503 "not configured" degradation path is verified live.

### Milestone M4 — Copy engine (Task 4, P0 — the defining feature) ✅ DONE in code; live run pending SOL

- [x] Copy settings CRUD (ratio, max/trade, max exposure, min trade, categories,
      enabled) with the demo preset (50%, 5 mUSDC, 25 mUSDC, Crypto, manual)
      — API done; UI currently saves to localStorage only (server sync is a known gap)
- [x] Copy-opportunity creation on leader trade (idempotent, one per follower)
- [x] Copy preview: fresh `quoteSwap` at review time, expected output, fee, slippage
- [x] Follower-authorized execution: follower signs their own swap; server verifies
      and marks the event `executed` with the follower's own signature
- [x] Validation matrix: balance, expiry, resolution, min size, exposure, slippage,
      duplicate execution (unique key), risk limits never exceeded — 38/38 unit tests pass
- [x] Copy history + status lifecycle (pending → approved → executed / failed / expired)
- [ ] **Gate:** the 10-step judge demo (see §7) runs end to end with two real
      devnet signatures — pending devnet SOL + a browser run.

### Milestone M5 — Analytics (Task 5, P1) ✅ DONE in code; verified against fixtures

- [x] Metrics engine: accuracy (resolved only), realized P&L, ROI, avg size,
      max drawdown, per-category, 7/30/90-day windows
- [x] Portfolio: mUSDC balance, open positions, exposure, unrealized/realized P&L,
      copied vs original, claimable winnings, tx history
- [x] Leaderboards (ROI, profit, accuracy, most resolved, most consistent) with
      sample sizes and minimum-sample gating; "insufficient data" states
- [ ] Market settlement + `claimWinnings` flow in the UI — claimable amounts shown;
      the claim execution itself is not yet wired (follow-up before audit day)
- [x] **Gate (fixture part):** metrics verified against a fixed fixture in unit tests;
      verification against real devnet trades is pending the SOL blocker. No fabricated
      stats anywhere.

### Milestone M6 — Polish + QA (Task 6, P1) 🔧 IN PROGRESS — build green; audit day Mon 7 Dec

- [ ] 13-item audit: wallet, burner provisioning, discovery, quotes, YES/NO trading,
      confirmation, following, feeds, copy settings, authorized copy trades,
      portfolio math, leaderboard math, settlement/claims — **runs Mon 7 Dec (audit day)**
- [x] Design polish: dark UI consistency, empty/loading states, tx feedback, mobile
- [x] Security sweep (preliminary, 2026-12-02): no exposed secrets in the repo
      (secret scan clean; `.env.local` gitignored and untracked; no base58 secrets
      in code), tx validation, copy limits, idempotency, financial math,
      devnet-only config (mainnet mint blocklisted in `src/lib/config.ts`)
- [x] Remove placeholder buttons and any fabricated data presented as real
- [x] **Gate (build part):** `npm run build` + `tsc` + `npm test` (38/38) all green,
      verified by the coordinator 2026-12-02. Fresh-browser test pending (needs SOL).

### Milestone M7 — Submission (P1) 🔧 IN PROGRESS

- [x] GitHub README, `SUBMISSION.md`, `docs/JUDGE_DEMO.md` (10-step instructions)
- [x] Demo data: three demo wallets A (forecaster), B (follower), C (comparison)
      funded with 1,000 mUSDC each (verified on-chain); several resolved markets +
      short-duration live markets — **pending devnet SOL for creation**
- [ ] Deploy to Vercel if credentials allow (otherwise flag as blocked) — **no credentials; blocked**
- [ ] 3-minute demo video (record if feasible; otherwise flag as blocked) — **pending SOL + a browser run**
- [x] Known limitations written honestly; never claim audited or mainnet-ready
- [x] **Traction (PREDICT bounty — biggest weight):** `docs/TRACTION.md` reports the
      REAL numbers (users 4, volume 0, markets created 0, trades 0) with Solscan links.
      No projected numbers anywhere. Numbers update when the SOL blocker clears.
- [x] **Why the pm-AMM section** present in ARCHITECTURE.md (§1.8) and the README
      (honest comparison vs order book, LMSR, constant-product AMM).
- [x] **One-sentence narrative** ("Don't just predict. Follow the people who get it
      right.") in the README, landing page, and submission description.
- [x] **Built-during-hackathon statement** in the README: everything in this repo is
      new, built 2–8 Dec 2026 for this hackathon. Open-source components disclosed
      (PREDICT pm-AMM program + @pm-amm/sdk, Solana web3.js, Supabase, Next.js).
- [x] **User step (registration DONE 2026-12-02 ~00:34 WAT):** the user registered on
      hackathons.solana.com with londonprecious02@gmail.com. The final submission step
      still needs HIS OWN sign-in on the site at the end — never sign in as him.
      Main-track judges: World, Phoenix, Solflare. Deadline Tue 8 Dec 2026 22:00 WAT;
      judging through 15 Dec. As of 2 Dec: 1,161 registered, 24 submissions.
- [ ] **Gate:** all acceptance criteria in §8 hold — **pending SOL + Supabase + Vercel**

---

## 7. Disclosures, demo wallets, and the judge demo

### 7.1 Disclosure text (shown in-app, verbatim)

> **Devnet demo — play money only.** All balances are mock USDC (mUSDC) on Solana
> Devnet. They have no monetary value and can never be withdrawn or converted.
>
> **Resolution depends on the market.** Markets created here through
> /create-oracle settle by Pyth Network oracle price and no one can change the
> outcome; other PREDICT markets listed in Discover are resolved manually by
> their creator (or designated resolver) — check the badge on each market.
> There is no dispute process in this demo.
>
> **No external audit.** The PREDICT protocol documentation currently identifies the
> absence of an external audit. MirrorMarkets itself has not been audited. Do not use
> it with real funds. This application is a hackathon demonstration on Devnet only
> and is not mainnet-ready.

Shown in: the footer (every page), the About page, the market-detail page above the
trade ticket, and the copy-trade approval modal. Repeated in `SUBMISSION.md` known
limitations.

### 7.2 Demo wallets (three, Devnet burner wallets)

| Wallet | Role | Prepared state |
|---|---|---|
| **A — Trader A** | Established forecaster | Pre-funded; several verified historical trades, including trades on markets that have since resolved (the reputation engine's input — never invented) |
| **B — Trader B** | Follower | Pre-funded; follows A; copy settings 50% / 5 mUSDC max per trade / 25 mUSDC max exposure / Crypto / manual approval |
| **C — Trader C** | Second trader for comparison | Pre-funded; independent trade history, used to show the leaderboard/profile comparison |

Account switching in the UI: the WalletBar lists the three demo wallets plus "new
burner wallet" and Phantom (devnet). Switching changes the active signer only — it
never moves funds between wallets and never signs for another wallet.

### 7.3 The 10-step judge demo (acceptance test for Task 4)

1. **Landing page** — branding, trending markets, featured traders, live activity,
   prominent **Try Demo** button.
2. **Connect wallet** — Try Demo provisions a burner wallet; the UI shows the address
   and mUSDC balance and labels the assets as test tokens with no monetary value.
3. **Discover a trader** — Traders section → Trader A's public profile with verified
   historical performance (accuracy, realized P&L, ROI, resolved count, activity).
   Never invent historical performance.
4. **Follow trader** — judge clicks Follow; stored in Supabase and reflected immediately.
5. **Configure copy trading** — Copy Trader → 50%, 5 mUSDC max/trade, 25 mUSDC max
   exposure, Crypto, manual approval. Save.
6. **Leader makes a trade** — switch to Trader A's wallet, open a live Devnet market,
   buy YES with mUSDC, confirm, display the Solscan Devnet tx link.
7. **Follower receives trade** — switch back to Trader B, open the Mirror Feed, show
   Trader A's trade (identity, market, outcome, size, signature, Copy button).
8. **Copy trade** — click Copy; the system calculates the proposed amount from B's
   settings, generates a FRESH PREDICT quote, shows expected output/fees/slippage,
   requests B's signature, executes, verifies confirmation on Solana.
9. **Verify both trades** — display both separate signatures; show A and B
   independently purchased positions; show separate balances and holdings.
10. **Portfolio and reputation** — open the portfolio (B's copied position), open A's
    profile (verified trades and resolved predictions building performance history).
    If a market has not resolved, do NOT fabricate a completed prediction or
    realized profit.

`docs/JUDGE_DEMO.md` will carry the same steps with exact clicks, expected
screenshots, and the real devnet signatures from the rehearsal run.

---

## 8. Acceptance criteria (the project is not complete until ALL hold)

- [ ] A new user can open the app.
- [ ] A Devnet wallet is connectable/provisionable (Try Demo burner + Phantom devnet).
- [ ] The user can view actual PREDICT markets.
- [ ] The user can buy YES or NO with a real Devnet transaction.
- [ ] Transactions are independently verifiable on Solscan Devnet.
- [ ] Users can follow traders.
- [ ] Leader trades appear in followers' feeds.
- [ ] Followers can configure copying limits.
- [ ] Followers can independently authorize copied positions.
- [ ] Copy events are tracked correctly (no duplicates, no over-limit execution).
- [ ] Portfolios show verified positions.
- [ ] Resolved markets update performance stats.
- [ ] The complete 10-step demo can be repeated reliably.

---

*End of architecture. Next: M0 scaffold, then M1 blockchain foundation.*

---
