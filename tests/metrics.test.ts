import { describe, expect, it } from "vitest";
import {
  computePortfolio,
  computeTraderMetrics,
  MIN_RESOLVED_FOR_ACCURACY,
  type VerifiedTrade,
} from "@/lib/analytics/metrics";
import { buildLedger } from "@/lib/analytics/ledger";

function trade(over: Partial<VerifiedTrade> & { marketId: number }): VerifiedTrade {
  return {
    side: "yes",
    amountMicro: 1_000_000,
    priceBps: 5000,
    category: "Crypto",
    winningSide: null,
    returnedMicro: 0,
    createdAt: new Date().toISOString(),
    ...over,
  };
}

describe("computeTraderMetrics", () => {
  it("accuracy counts only resolved markets", () => {
    const trades = [
      trade({ marketId: 1, winningSide: 1, side: "yes", returnedMicro: 2_000_000 }), // correct
      trade({ marketId: 2, winningSide: 2, side: "yes", returnedMicro: 0 }), // wrong
      trade({ marketId: 3, winningSide: null }), // unresolved: not counted
      trade({ marketId: 4, winningSide: null }),
    ];
    const m = computeTraderMetrics(trades);
    expect(m.resolvedCount).toBe(2);
    expect(m.correctCount).toBe(1);
    expect(m.tradesCount).toBe(4);
  });

  it("accuracy is null below the 5-resolved minimum sample", () => {
    const trades = [
      trade({ marketId: 1, winningSide: 1, side: "yes", returnedMicro: 2_000_000 }),
      trade({ marketId: 2, winningSide: 1, side: "yes", returnedMicro: 2_000_000 }),
    ];
    const m = computeTraderMetrics(trades);
    expect(m.resolvedCount).toBe(2);
    expect(m.accuracyBps).toBeNull();
    expect(m.sampleSufficient).toBe(false);
    expect(MIN_RESOLVED_FOR_ACCURACY).toBe(5);
  });

  it("accuracy is reported once the sample is sufficient (4/5 = 8000 bps)", () => {
    const trades = [
      trade({ marketId: 1, winningSide: 1, side: "yes", returnedMicro: 2_000_000 }),
      trade({ marketId: 2, winningSide: 1, side: "yes", returnedMicro: 2_000_000 }),
      trade({ marketId: 3, winningSide: 1, side: "yes", returnedMicro: 2_000_000 }),
      trade({ marketId: 4, winningSide: 1, side: "yes", returnedMicro: 2_000_000 }),
      trade({ marketId: 5, winningSide: 2, side: "yes", returnedMicro: 0 }),
    ];
    const m = computeTraderMetrics(trades);
    expect(m.resolvedCount).toBe(5);
    expect(m.correctCount).toBe(4);
    expect(m.accuracyBps).toBe(8000);
    expect(m.sampleSufficient).toBe(true);
  });

  it("ROI math: +3 mUSDC realized on 5 mUSDC staked = 6000 bps", () => {
    const trades = [
      trade({ marketId: 1, winningSide: 1, side: "yes", returnedMicro: 2_000_000 }), // +1
      trade({ marketId: 2, winningSide: 1, side: "yes", returnedMicro: 2_000_000 }), // +1
      trade({ marketId: 3, winningSide: 1, side: "yes", returnedMicro: 2_000_000 }), // +1
      trade({ marketId: 4, winningSide: 2, side: "yes", returnedMicro: 0 }), // -1
      trade({ marketId: 5, winningSide: 2, side: "yes", returnedMicro: 0 }), // -1
    ];
    const m = computeTraderMetrics(trades);
    expect(m.totalStakedMicro).toBe(5_000_000);
    expect(m.realizedPnlMicro).toBe(1_000_000);
    expect(m.roiBps).toBe(2000);
    expect(m.avgPositionMicro).toBe(1_000_000);
  });

  it("ROI is null with no stake; empty input gives zeroed metrics", () => {
    const m = computeTraderMetrics([]);
    expect(m.roiBps).toBeNull();
    expect(m.accuracyBps).toBeNull();
    expect(m.tradesCount).toBe(0);
    expect(m.maxDrawdownBps).toBeNull();
  });

  it("max drawdown: a -1 mUSDC dip on 2 mUSDC staked = 5000 bps", () => {
    const t0 = new Date("2026-12-01T00:00:00Z").toISOString();
    const t1 = new Date("2026-12-01T01:00:00Z").toISOString();
    const trades = [
      trade({ marketId: 1, winningSide: 2, side: "yes", returnedMicro: 0, createdAt: t0 }), // -1
      trade({ marketId: 2, winningSide: 1, side: "yes", returnedMicro: 2_000_000, createdAt: t1 }), // +1
    ];
    const m = computeTraderMetrics(trades);
    expect(m.maxDrawdownBps).toBe(5000);
  });

  it("category breakdown splits resolved/correct/P&L per category", () => {
    const trades = [
      trade({ marketId: 1, category: "Crypto", winningSide: 1, side: "yes", returnedMicro: 2_000_000 }),
      trade({ marketId: 2, category: "Sports", winningSide: 2, side: "yes", returnedMicro: 0 }),
      trade({ marketId: 3, category: "Sports", winningSide: null }),
    ];
    const m = computeTraderMetrics(trades);
    expect(m.byCategory.Crypto).toEqual({ resolved: 1, correct: 1, pnlMicro: 1_000_000 });
    expect(m.byCategory.Sports).toEqual({ resolved: 1, correct: 0, pnlMicro: -1_000_000 });
  });
});

describe("buildLedger (Finding 6)", () => {
  const t0 = new Date("2026-12-01T00:00:00Z").toISOString();
  const t1 = new Date("2026-12-01T01:00:00Z").toISOString();

  it("partial sell removes pro-rata cost basis and keeps the remainder", () => {
    const s = buildLedger([
      { marketId: 9, side: "yes", direction: "buy", amountMicro: 5_000_000, outMicro: 10_000_000, winningSide: null, category: "Crypto", createdAt: t0 },
      { marketId: 9, side: "yes", direction: "sell", amountMicro: 5_000_000, outMicro: 4_000_000, winningSide: null, category: "Crypto", createdAt: t1 },
    ]);
    expect(s.positions).toHaveLength(1);
    expect(s.positions[0].tokensMicro).toBe(5_000_000);
    expect(s.positions[0].costBasisMicro).toBe(2_500_000);
    expect(s.positions[0].deployedMicro).toBe(5_000_000);
    expect(s.positions[0].realizedPnlMicro).toBe(1_500_000);
    expect(s.totalDeployedMicro).toBe(5_000_000);
    expect(s.realizedPnlMicro).toBe(1_500_000);
    expect(s.marketsTraded).toBe(1);
  });

  it("a sell with no recorded buys books proceeds with zero cost basis removed", () => {
    const s = buildLedger([
      { marketId: 9, side: "yes", direction: "sell", amountMicro: 5_000_000, outMicro: 4_000_000, winningSide: null, category: "Crypto", createdAt: t1 },
    ]);
    expect(s.positions[0].tokensMicro).toBe(0);
    expect(s.positions[0].realizedPnlMicro).toBe(4_000_000);
  });
});

describe("computeTraderMetrics — Finding 6 regressions", () => {
  const t0 = new Date("2026-12-01T00:00:00Z").toISOString();
  const t1 = new Date("2026-12-01T01:00:00Z").toISOString();

  it("multiple fills on one unresolved market deploy once per fill and realise nothing yet", () => {
    const trades = [
      trade({ marketId: 9, side: "yes", amountMicro: 5_000_000, tokensMicro: 7_762_809, winningSide: null, createdAt: t0 }),
      trade({ marketId: 9, side: "yes", amountMicro: 5_000_000, tokensMicro: 7_762_809, winningSide: null, createdAt: t1 }),
    ];
    const m = computeTraderMetrics(trades);
    expect(m.totalStakedMicro).toBe(10_000_000);
    expect(m.realizedPnlMicro).toBe(0);
    expect(m.resolvedCount).toBe(0);
    expect(m.tradesCount).toBe(2);
  });

  it("partial sell realises proceeds minus pro-rata cost basis", () => {
    // Buy 10M YES tokens for 5 mUSDC, sell half the tokens for 4 mUSDC.
    const trades = [
      trade({ marketId: 9, side: "yes", direction: "buy", amountMicro: 5_000_000, tokensMicro: 10_000_000, winningSide: null, createdAt: t0 }),
      trade({ marketId: 9, side: "yes", direction: "sell", amountMicro: 5_000_000, returnedMicro: 4_000_000, winningSide: null, createdAt: t1 }),
    ];
    const m = computeTraderMetrics(trades);
    // Cost removed: 5M * 5M/10M = 2.5M; realised = 4M - 2.5M = +1.5M.
    expect(m.realizedPnlMicro).toBe(1_500_000);
    expect(m.totalStakedMicro).toBe(5_000_000); // sells deploy no new capital
    expect(m.roiBps).toBe(3000);
    expect(m.resolvedCount).toBe(0);
  });

  it("partial sell then winning resolution: sell P&L + remaining tokens at 1 mUSDC", () => {
    const trades = [
      trade({ marketId: 9, side: "yes", direction: "buy", amountMicro: 5_000_000, tokensMicro: 10_000_000, winningSide: 1, createdAt: t0 }),
      trade({ marketId: 9, side: "yes", direction: "sell", amountMicro: 5_000_000, returnedMicro: 4_000_000, winningSide: 1, createdAt: t1 }),
    ];
    const m = computeTraderMetrics(trades);
    // Sell +1.5M; remaining 5M tokens worth 5M on cost 2.5M = +2.5M.
    expect(m.realizedPnlMicro).toBe(4_000_000);
    expect(m.totalStakedMicro).toBe(5_000_000);
    expect(m.roiBps).toBe(8000);
    expect(m.resolvedCount).toBe(1);
    expect(m.correctCount).toBe(1);
  });

  it("Trader A: two fills on one YES-won market count as ONE resolved prediction", () => {
    // Seeded data: 2 buys of 5 mUSDC on market 267361431037972, YES won,
    // 15,525,618 tokens claimed for +5,525,618 mUSDC realised.
    const trades = [
      trade({ marketId: 267361431037972, side: "yes", amountMicro: 5_000_000, tokensMicro: 7_762_809, winningSide: 1, returnedMicro: 0, createdAt: t0 }),
      trade({ marketId: 267361431037972, side: "yes", amountMicro: 5_000_000, tokensMicro: 7_762_809, winningSide: 1, returnedMicro: 0, createdAt: t1 }),
    ];
    const m = computeTraderMetrics(trades);
    expect(m.resolvedCount).toBe(1); // was 2 when every fill counted
    expect(m.correctCount).toBe(1);
    expect(m.tradesCount).toBe(2);
    expect(m.totalStakedMicro).toBe(10_000_000);
    expect(m.realizedPnlMicro).toBe(5_525_618);
    expect(m.roiBps).toBe(5526);
  });

  it("losing resolution realises the full cost basis as a loss", () => {
    const trades = [
      trade({ marketId: 9, side: "yes", amountMicro: 5_000_000, tokensMicro: 10_000_000, winningSide: 2 }),
    ];
    const m = computeTraderMetrics(trades);
    expect(m.resolvedCount).toBe(1);
    expect(m.correctCount).toBe(0);
    expect(m.realizedPnlMicro).toBe(-5_000_000);
    expect(m.totalStakedMicro).toBe(5_000_000);
    expect(m.roiBps).toBe(-10_000);
    expect(m.accuracyBps).toBeNull(); // below the 5-resolved minimum
  });

  it("winning resolution values tokens at 1 mUSDC each", () => {
    const trades = [
      trade({ marketId: 9, side: "yes", amountMicro: 5_000_000, tokensMicro: 10_000_000, winningSide: 1 }),
    ];
    const m = computeTraderMetrics(trades);
    expect(m.resolvedCount).toBe(1);
    expect(m.correctCount).toBe(1);
    expect(m.realizedPnlMicro).toBe(5_000_000);
    expect(m.totalStakedMicro).toBe(5_000_000);
    expect(m.roiBps).toBe(10_000);
  });

  it("ROI denominator counts only USDC deployed, never token amounts", () => {
    // Buy 5 mUSDC -> 10M tokens, sell ALL tokens for 6 mUSDC.
    // Old code: staked 5M + 10M = 15M, P&L 6M - 10M = -4M (mixed units).
    const trades = [
      trade({ marketId: 9, side: "yes", direction: "buy", amountMicro: 5_000_000, tokensMicro: 10_000_000, winningSide: null, createdAt: t0 }),
      trade({ marketId: 9, side: "yes", direction: "sell", amountMicro: 10_000_000, returnedMicro: 6_000_000, winningSide: null, createdAt: t1 }),
    ];
    const m = computeTraderMetrics(trades);
    expect(m.totalStakedMicro).toBe(5_000_000);
    expect(m.realizedPnlMicro).toBe(1_000_000);
    expect(m.roiBps).toBe(2000);
  });
});

describe("computePortfolio", () => {
  it("marks open positions to market and counts claimable winnings", () => {
    const p = computePortfolio([
      { marketId: 1, side: "yes", balanceMicro: 2_000_000, costBasisMicro: 1_000_000, currentPrice: 0.6, resolved: false, winningSide: null },
      { marketId: 2, side: "yes", balanceMicro: 1_000_000, costBasisMicro: 1_000_000, currentPrice: 0.5, resolved: true, winningSide: 1 },
      { marketId: 3, side: "no", balanceMicro: 1_000_000, costBasisMicro: 1_000_000, currentPrice: 0.5, resolved: true, winningSide: 1 },
    ]);
    expect(p.openPositions).toBe(3);
    expect(p.totalExposureMicro).toBe(3_000_000);
    expect(p.claimableMicro).toBe(1_000_000); // only the winning YES tokens
    // Unrealized: (2M*0.6 - 1M) + (1M - 1M) + (0 - 1M) = 200k + 0 - 1M = -800k
    expect(p.unrealizedPnlMicro).toBe(-800_000);
  });
});
