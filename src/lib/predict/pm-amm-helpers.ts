/**
 * pm-AMM market helpers: current state, exact swap quotes in all 6 directions,
 * and batched market reads. Copy this file into your project.
 *
 * Why it exists: on-chain reserves are stored as of the market's last write,
 * and every swap first accrues (liquidity decays as L_eff = L_0·√(T−t)).
 * Quoting the stored reserves against today's L_eff over-promises output by
 * a few % on a market that hasn't traded for a while, so a tight `minOutput`
 * fails with `SlippageExceeded (6007)`. `marketState()` rescales the reserves
 * to `now` the way the program does, and `quoteSwap()` reproduces the
 * program's swap math, fee included.
 *
 * DO NOT rescale from `lastAccrualTs`. Verified on devnet 2026-12-02:
 * `deposit_liquidity` writes the new reserves but leaves `lastAccrualTs` at
 * the creation time (three live markets with a standalone deposit 1s after
 * creation still read `lastAccrualTs == startTs`). Rescaling by
 * L_eff(now)/L_eff(lastAccrualTs) therefore shrinks the reserves a second
 * time whenever create and seed are separate transactions — on the oracle
 * markets (126s create→seed gap) it understated a 5 mUSDC YES quote as
 * 5,515,492 against a verified on-chain fill of 8,611,197. Instead,
 * `marketState()` recovers the curve position `u` from the stored reserves
 * alone (u/base(u) = (y−x)/y, strictly increasing, so invertible by
 * bisection) and re-derives the reserve LEVELS at today's L_eff. Stored
 * reserves are always on the curve, so this is exact for every real market
 * state — and identical to the lastAccrualTs rescale whenever that field
 * happens to be fresh (bundled create+seed, post-swap states).
 *
 * Deps: @pm-amm/sdk (math only), @solana/web3.js
 */
import type { PublicKey } from "@solana/web3.js";
import type { MarketAccount, PmAmmClient, SwapDirection } from "@pm-amm/sdk";
import { capitalPhi, i80f48ToNumber, phi } from "@pm-amm/sdk/math";

const FEE_BPS = 200; // 2% on the USDC leg; YES<->NO is free
const Z_CLAMP = 5.9; // the program clamps the sell-side z to ±5.9

export interface MarketState {
  /** YES / NO reserves rescaled to `now` (raw 6-dp units). */
  x: number;
  y: number;
  lEff: number;
  /** YES price in [0, 1] (the winning side once resolved). */
  price: number;
  secondsLeft: number;
  expired: boolean;
  resolved: boolean;
  /** Market.winningSide: 0 = unresolved, 1 = YES, 2 = NO. */
  winner: "yes" | "no" | null;
}

const nowSecs = () => Math.floor(Date.now() / 1000);

/** State of a market as the program would see it at `now` (after accrual). */
export function marketState(m: MarketAccount, now = nowSecs()): MarketState {
  const endTs = m.endTs.toNumber();
  const lZero = i80f48ToNumber(m.lZero);
  const secondsLeft = Math.max(endTs - now, 0);
  const lEff = lZero * Math.sqrt(Math.max(endTs - now, 1));
  const xStored = i80f48ToNumber(m.reserveYes);
  const yStored = i80f48ToNumber(m.reserveNo);
  const winner = m.winningSide === 1 ? "yes" : m.winningSide === 2 ? "no" : null;
  // Current reserves, recovered from the stored reserves WITHOUT
  // lastAccrualTs (see the header: a standalone deposit leaves that field
  // at the creation time while the reserves are current-as-of-deposit, so
  // rescaling from it double-discounts). On the curve
  // x = L·(base(u)−u), y = L·base(u), so u/base(u) = (y−x)/y — and
  // u/base(u) is strictly increasing (derivative φ(u)/base(u)² > 0), so `u`
  // is uniquely determined by the stored reserves alone. Re-derive the
  // LEVELS at today's L_eff; the price Φ(u) is unchanged by the rescale.
  let x = 0;
  let y = 0;
  let u = 0;
  let onCurve = false;
  if (xStored > 0 && yStored > 0 && lEff > 0) {
    u = solveCurveU((yStored - xStored) / yStored);
    const b = base(u);
    if (b > 0) {
      x = Math.max(0, lEff * (b - u));
      y = Math.max(0, lEff * b);
      onCurve = true;
    }
  }
  const price = winner ? (winner === "yes" ? 1 : 0) : onCurve ? capitalPhi(u) : 0.5;
  return {
    x,
    y,
    lEff,
    price,
    secondsLeft,
    expired: secondsLeft === 0,
    resolved: m.resolved,
    winner,
  };
}

// ---- the pm-AMM curve: x = L(uΦ(u)+φ(u)−u), y = L(uΦ(u)+φ(u)), u = (y−x)/L ----

const base = (u: number) => u * capitalPhi(u) + phi(u);

/** Solve base(u) = t (base is increasing) by bisection. */
function solveU(f: (u: number) => number, target: number, increasing: boolean): number {
  let lo = -40;
  let hi = 40;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    const v = f(mid);
    if (increasing ? v < target : v > target) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/**
 * Invert g(u) = u/base(u) by bisection. g is strictly increasing
 * (derivative φ(u)/base(u)² > 0), g(−10) ≈ −1e25, g(10) ≈ 1 — far wider
 * than any real reserve ratio — so a 60-iteration bisection on [−10, 10]
 * pins `u` to ~1e-17. Deliberately tighter than solveU: marketState runs
 * once per listed market per poll, and 200 iterations there would be pure
 * waste.
 */
function solveCurveU(r: number): number {
  let lo = -10;
  let hi = 10;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (mid / base(mid) < r) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}
const xFromY = (y: number, L: number) => y - L * solveU(base, y / L, true);
const yFromX = (x: number, L: number) => {
  const u = solveU((v) => base(v) - v, x / L, false);
  return x + u * L;
};

/** Gross curve output for `dIn` (raw units, after the input fee). */
function curveOut(s: MarketState, dir: SwapDirection, dIn: number): number {
  const { x, y, lEff: L } = s;
  const clampZ = (z: number) => Math.max(-Z_CLAMP, Math.min(Z_CLAMP, z));
  switch (dir) {
    case "usdcToYes":
      return dIn + (x - xFromY(y + dIn, L));
    case "usdcToNo":
      return dIn + (y - yFromX(x + dIn, L));
    case "yesToUsdc":
      return y - L * base(clampZ((y - x - dIn) / L));
    case "noToUsdc": {
      const z = clampZ((y - x + dIn) / L);
      return x - L * (base(z) - z);
    }
    case "yesToNo":
      return y - yFromX(x + dIn, L);
    case "noToYes":
      return x - xFromY(y + dIn, L);
  }
}

export interface SwapQuote {
  /** What the user receives, raw 6-dp units (net of the 2% fee). */
  out: number;
  /** Fee charged on the USDC leg, raw units. */
  fee: number;
  /**
   * Price per token, in mUSDC (mUSDC leg ÷ token leg). For a buy this is
   * amountIn / out; for a sell it is out / amountIn. Displayed as a percent
   * (0.515 → "51.5%"). Was `out / amountIn` (tokens per mUSDC), which
   * displayed an inverted price (a 50 mUSDC → 97.17 NO quote read "194.3%").
   */
  avgPrice: number;
}

/**
 * Exact quote for `client.send.swap(market, direction, amountIn, minOutput)`.
 * `amountIn` in raw 6-dp units (5_000_000 = 5 mUSDC or 5 tokens).
 */
export function quoteSwap(
  m: MarketAccount,
  direction: SwapDirection,
  amountIn: number,
  now = nowSecs(),
): SwapQuote {
  const s = marketState(m, now);
  if (s.resolved || s.expired) throw new Error("market is resolved or expired: no swaps");
  const usdcIn = direction === "usdcToYes" || direction === "usdcToNo";
  const usdcOut = direction === "yesToUsdc" || direction === "noToUsdc";
  const feeIn = usdcIn ? Math.floor((amountIn * FEE_BPS) / 10_000) : 0;
  const gross = Math.max(Math.floor(curveOut(s, direction, amountIn - feeIn)), 0);
  const feeOut = usdcOut ? Math.floor((gross * FEE_BPS) / 10_000) : 0;
  const out = gross - feeOut;
  // Price per token in mUSDC: mUSDC leg ÷ token leg. Buys pay amountIn mUSDC
  // for `out` tokens; sells receive `out` mUSDC for amountIn tokens.
  const avgPrice =
    amountIn > 0 && out > 0 ? (usdcOut ? out / amountIn : amountIn / out) : 0;
  return { out, fee: feeIn + feeOut, avgPrice };
}

/** `minOutput` for a swap with `slippageBps` tolerance (default 1%). */
export function minOutput(q: SwapQuote, slippageBps = 100): number {
  return Math.floor((q.out * (10_000 - slippageBps)) / 10_000);
}

/**
 * Read many markets in ONE RPC call (the public devnet RPC rate-limits hard).
 * Returns null for addresses that aren't markets.
 */
export async function fetchMarkets(
  client: PmAmmClient,
  pdas: PublicKey[],
): Promise<(MarketAccount | null)[]> {
  // The typed AccountFetcher doesn't expose fetchMultiple; the Anchor one does.
  const ns = client.program.account as unknown as {
    market: { fetchMultiple(a: PublicKey[]): Promise<(MarketAccount | null)[]> };
  };
  return ns.market.fetchMultiple(pdas);
}
