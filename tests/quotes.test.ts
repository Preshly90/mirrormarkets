import { describe, expect, it } from "vitest";
import { BN } from "@anchor-lang/core";
import type { MarketAccount } from "@pm-amm/sdk";
import { PublicKey } from "@solana/web3.js";
import { getTradeQuote, isQuoteStale, QUOTE_MAX_AGE_SECS } from "@/lib/predict/quotes";
import { marketState, quoteSwap } from "@/lib/predict/pm-amm-helpers";
import { micro } from "@/lib/predict/units";

/** Encode a plain number as I80F48 (the on-chain fixed-point format). */
const i80 = (x: number): BN => new BN(2).pow(new BN(48)).mul(new BN(Math.round(x)));

function market(over: Partial<MarketAccount> = {}): MarketAccount {
  const now = Math.floor(Date.now() / 1000);
  const base: Partial<MarketAccount> = {
    authority: PublicKey.default,
    marketId: new BN(1),
    collateralMint: PublicKey.default,
    yesMint: PublicKey.default,
    noMint: PublicKey.default,
    vault: PublicKey.default,
    startTs: new BN(now - 60),
    endTs: new BN(now + 3600),
    lZero: i80(10_000_000),
    reserveYes: i80(500_000_000),
    reserveNo: i80(500_000_000),
    lastAccrualTs: new BN(now),
    cumYesPerShare: new BN(0),
    cumNoPerShare: new BN(0),
    totalYesDistributed: new BN(0),
    totalNoDistributed: new BN(0),
    totalLpShares: new BN(0),
    resolved: false,
    winningSide: 0,
    bump: 255,
    name: [...Buffer.from("Will BTC top $200k?")],
    initialPriceBps: 5000,
    group: PublicKey.default,
    unclaimedExcessYes: new BN(0),
    unclaimedExcessNo: new BN(0),
  };
  return { ...base, ...over } as unknown as MarketAccount;
}

describe("getTradeQuote (official quoteSwap/minOutput only)", () => {
  it("quotes a live market: out > 0, fee = 2% of input, minOutput < out", () => {
    const q = getTradeQuote(market(), "usdcToYes", micro(1_000_000));
    expect(q.outMicro).toBeGreaterThan(0);
    expect(q.feeMicro).toBe(20_000); // 2% of 1_000_000
    expect(q.minOutMicro).toBeLessThan(q.outMicro);
    expect(q.minOutMicro).toBe(Math.floor((q.outMicro * 9900) / 10_000)); // 1% slippage
    expect(q.avgPrice).toBeGreaterThan(0);
    expect(q.amountInMicro).toBe(1_000_000);
    expect(q.slippageBps).toBe(100);
  });

  it("quotes the NO side too, with the same 2% fee", () => {
    const q = getTradeQuote(market(), "usdcToNo", micro(2_000_000));
    expect(q.outMicro).toBeGreaterThan(0);
    expect(q.feeMicro).toBe(40_000);
  });

  it("avgPrice is the price per token (amountIn / out), not tokens per mUSDC", () => {
    const q = getTradeQuote(market(), "usdcToYes", micro(1_000_000));
    // Definition: mUSDC paid per token received.
    expect(q.avgPrice).toBeCloseTo(q.amountInMicro / q.outMicro, 10);
    // The old inverted semantics (out / amountIn) would have read ~196%
    // (out/amountIn ≈ 1.96 on the repaired on-curve state) instead of a
    // ~51% price. The ~413 figure the old comment quoted was an artifact
    // of pricing the fixture's off-curve stored reserves (500M/500M)
    // at face value; marketState now re-derives on-curve reserves
    // (~239.37M each), so the ratio is a sane ~1.96 tokens per mUSDC.
    expect(q.avgPrice).toBeLessThan(1);
    expect(q.outMicro / q.amountInMicro).toBeGreaterThan(1.9);
    expect(q.outMicro / q.amountInMicro).toBeLessThan(2.0);
    // priceBps stored for trades derives from the corrected price.
    expect(Math.round(q.avgPrice * 10_000)).toBe(
      Math.round((q.amountInMicro / q.outMicro) * 10_000),
    );
  });

  it("avgPrice is near the 50% market price on a curve-consistent market", () => {
    // Reserves on the curve: x = y = L_eff · base(0) ≈ 0.3989 · L_eff, with
    // lZero 10M and 3600s left (L_eff = 600M). A 50 mUSDC NO buy then prices
    // near 50% — the live case that used to display "Avg. price 194.3%"
    // for a 50 mUSDC → 97.17 NO quote now reads ~51–55%.
    const onCurve = market({ reserveYes: i80(239_340_000), reserveNo: i80(239_340_000) });
    const q = getTradeQuote(onCurve, "usdcToNo", micro(50_000_000));
    expect(q.avgPrice).toBeGreaterThan(0.5);
    expect(q.avgPrice).toBeLessThan(0.6);
    expect(q.outMicro).toBeGreaterThan(0);
  });

  it("throws for a resolved market", () => {
    expect(() => getTradeQuote(market({ resolved: true, winningSide: 1 }), "usdcToYes", micro(1_000_000))).toThrow(
      /resolved or expired/,
    );
  });

  it("throws for an expired market", () => {
    const now = Math.floor(Date.now() / 1000);
    expect(() =>
      getTradeQuote(market({ endTs: new BN(now - 10) }), "usdcToYes", micro(1_000_000)),
    ).toThrow(/resolved or expired/);
  });
});

describe("isQuoteStale", () => {
  it("a fresh quote is not stale; one older than 30s is", () => {
    const q = getTradeQuote(market(), "usdcToYes", micro(1_000_000));
    expect(QUOTE_MAX_AGE_SECS).toBe(30);
    expect(isQuoteStale(q)).toBe(false);
    expect(isQuoteStale(q, q.quotedAtSecs + 31)).toBe(true);
    expect(isQuoteStale(q, q.quotedAtSecs + 30)).toBe(false);
  });
});

/**
 * Regression: quotes after a STANDALONE deposit (oracle markets, 2026-12-02).
 *
 * Real on-chain numbers. YES market #166534357407595 (PDA
 * J3ukEYGQoh1ZKoUctJE53Bu5agrjNkHP6wtj7SaV9y4y) and NO market
 * #158856991544400 were created with initialPriceBps 0 (50/50) and seeded
 * with a SEPARATE 10 mUSDC depositLiquidity tx 126s / 55s after creation —
 * the wrapper's create does not seed, unlike the standard demo markets
 * (bundled create+seed in one tx). deposit_liquidity writes the reserves
 * but leaves lastAccrualTs at the creation time, so rescaling from
 * lastAccrualTs understated the quotes: YES 5,515,492 against a verified
 * on-chain fill of 8,611,197 (tx 5n3HPVbj…), NO 7,358,483 against
 * 8,611,809 (tx 2y2KnHLU…). marketState must recover the true state from
 * the stored reserves alone, so these fixtures pin the CORRECTED quotes.
 * (quoteSwap takes an explicit `now` — getTradeQuote would throw here
 * because both markets are long expired in real time.)
 */
describe("quote after a standalone deposit (oracle markets, 2026-12-02)", () => {
  const oracleYes = () =>
    market({
      marketId: new BN(166534357407595),
      startTs: new BN(1796197738),
      endTs: new BN(1796198097),
      lZero: i80(1638634),
      reserveYes: i80(10_000_000),
      reserveNo: i80(10_000_000),
      lastAccrualTs: new BN(1796197738), // creation time, NOT the deposit
    });
  const oracleNo = () =>
    market({
      marketId: new BN(158856991544400),
      startTs: new BN(1796197811),
      endTs: new BN(1796198170),
      lZero: i80(1437650),
      reserveYes: i80(10_000_000),
      reserveNo: i80(10_000_000),
      lastAccrualTs: new BN(1796197811), // creation time, NOT the deposit
    });

  it("YES oracle market quotes the verified fill, not the recorded 5,515,492", () => {
    // Quote 1s before the trade landed (blockTime 1796197871); verified
    // fill 8,611,197. The pinned value is 2,019 above the fill because the
    // fixture rounds lZero to an integer (true 1638634.16…) — well within
    // 0.1%. The pre-fix value on this exact fixture was 5,515,494.
    const q = quoteSwap(oracleYes(), "usdcToYes", 5_000_000, 1796197870);
    expect(q.out).toBe(8613216);
    expect(q.out).toBeGreaterThan(8_500_000);
    expect(q.fee).toBe(100_000);
  });

  it("NO oracle market quotes the verified fill, not the recorded 7,358,483", () => {
    // Quote 2s before the trade landed (blockTime 1796197876); verified
    // fill 8,611,809. The pre-fix value on this exact fixture was 7,358,482.
    const q = quoteSwap(oracleNo(), "usdcToYes", 5_000_000, 1796197874);
    expect(q.out).toBe(8614907);
    expect(q.out).toBeGreaterThan(8_500_000);
    expect(q.fee).toBe(100_000);
  });

  it("marketState ignores lastAccrualTs: createT vs depositT vs now agree", () => {
    // The stored reserves are the same in all three; only the (stale)
    // lastAccrualTs differs. The pre-fix code returned x=y=7,934,270 for
    // lastAcc=createT and x=y=9,849,291 for lastAcc=now — a 24% spread.
    const states = [1796197738, 1796197864, 1796197870].map((lastAcc) =>
      marketState(
        market({
          endTs: new BN(1796198097),
          lZero: i80(1638634),
          reserveYes: i80(10_000_000),
          reserveNo: i80(10_000_000),
          lastAccrualTs: new BN(lastAcc),
        }),
        1796197870,
      ),
    );
    for (const s of states.slice(1)) {
      expect(s.x).toBe(states[0].x);
      expect(s.y).toBe(states[0].y);
      expect(s.price).toBe(states[0].price);
      expect(s.lEff).toBe(states[0].lEff);
    }
    expect(states[0].x).toBeCloseTo(9_849_291, -2);
    expect(states[0].price).toBeCloseTo(0.5, 6);
  });

  it("recovers skewed post-trade reserves despite a stale lastAccrualTs", () => {
    // Post-trade YES-market state as of the trade (blockTime 1796197871),
    // reconstructed from the verified fill: x = 9,827,573 − (8,611,197 −
    // 4,900,000), y = 9,827,573 + 4,900,000. lastAccrualTs is still the
    // creation time. The pre-fix code shrank these to x≈4.85M.
    const s = marketState(
      market({
        endTs: new BN(1796198097),
        lZero: i80(1638634),
        reserveYes: i80(6116376),
        reserveNo: i80(14727573),
        lastAccrualTs: new BN(1796197738),
      }),
      1796197871,
    );
    expect(s.x).toBeCloseTo(6116376, -1);
    expect(s.y).toBeCloseTo(14727573, -1);
    expect(s.price).toBeCloseTo(0.636667, 5);
    // A second identical 5 mUSDC buy right after the first prices the same
    // under the old and new code (7,114,527 vs 7,114,529) — the fix only
    // changes states whose lastAccrualTs is stale.
    const q = quoteSwap(
      market({
        endTs: new BN(1796198097),
        lZero: i80(1638634),
        reserveYes: i80(6116376),
        reserveNo: i80(14727573),
        lastAccrualTs: new BN(1796197738),
      }),
      "usdcToYes",
      5_000_000,
      1796197871,
    );
    expect(q.out).toBe(7114527);
  });
});
