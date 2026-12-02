/**
 * Quotes — HARD CONSTRAINT #2.
 *
 * NEVER calculate swap quotes from stale reserves. Every quote and every
 * `minOutput` in this app comes from the official `quoteSwap` / `minOutput`
 * in `pm-amm-helpers.ts`, which rescale the stored reserves to `now` the way
 * the program does (quoting stored reserves against today's L_eff over-promises
 * by +15–80% and fails with SlippageExceeded (6007)). No other file may
 * implement pricing math for a trade.
 *
 * `quoteSwap` takes RAW micro-units and returns raw micro-units. The branded
 * MicroUsdc type is the boundary: callers pass MicroUsdc in, get MicroUsdc out.
 */
import type { MarketAccount, SwapDirection } from "@pm-amm/sdk";
import { minOutput as officialMinOutput, quoteSwap } from "./pm-amm-helpers";
import type { MicroUsdc } from "./units";

export interface TradeQuote {
  direction: SwapDirection;
  /** Input the user pays, raw micro-units. */
  amountInMicro: MicroUsdc;
  /** What the user receives, raw micro-units (net of the 2% fee). */
  outMicro: MicroUsdc;
  /** PREDICT fee on the USDC leg (2%), raw micro-units. */
  feeMicro: MicroUsdc;
  /** Price per token, in mUSDC (mUSDC leg ÷ token leg). */
  avgPrice: number;
  /** Minimum output at the given slippage tolerance (default 1%). */
  minOutMicro: MicroUsdc;
  /** Slippage tolerance used, in bps. */
  slippageBps: number;
  /** Unix seconds the quote was computed at. Quotes go stale — re-quote before signing. */
  quotedAtSecs: number;
}

/**
 * The ONLY way to price a trade in this app. Throws (via quoteSwap) if the
 * market is resolved or expired.
 */
export function getTradeQuote(
  market: MarketAccount,
  direction: SwapDirection,
  amountInMicro: MicroUsdc,
  slippageBps = 100,
): TradeQuote {
  const q = quoteSwap(market, direction, amountInMicro);
  return {
    direction,
    amountInMicro,
    outMicro: q.out as MicroUsdc,
    feeMicro: q.fee as MicroUsdc,
    avgPrice: q.avgPrice,
    minOutMicro: officialMinOutput(q, slippageBps) as MicroUsdc,
    slippageBps,
    quotedAtSecs: Math.floor(Date.now() / 1000),
  };
}

/** A quote is stale after this many seconds — the UI must re-quote before signing. */
export const QUOTE_MAX_AGE_SECS = 30;

export function isQuoteStale(quote: TradeQuote, nowSecs = Math.floor(Date.now() / 1000)): boolean {
  return nowSecs - quote.quotedAtSecs > QUOTE_MAX_AGE_SECS;
}
