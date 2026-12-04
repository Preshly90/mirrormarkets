/**
 * Tests for src/lib/portfolio/pnl.ts — pure mark-to-market math:
 * - A YES position values at yesPrice, a NO position at 1 - yesPrice.
 * - Unrealized P&L is value now minus cost basis (negative when underwater).
 * - A resolved market prices at 1/0, so the value is the claimable payout.
 * - A position with no live price values as null — never a guessed price.
 * - Totals sum priced positions only and count the unpriced ones.
 */
import { describe, expect, it } from "vitest";
import {
  positionCurrentValueMicro,
  positionSideBalance,
  positionTokenPrice,
  totalUnrealizedPnlMicro,
  unrealizedPnlMicro,
  type PricedPosition,
} from "@/lib/portfolio/pnl";

function yesPosition(over: Partial<PricedPosition> = {}): PricedPosition {
  return { side: "yes", yesBalance: 7_347_884, noBalance: 0, costBasis: 5_000_000, ...over };
}

function noPosition(over: Partial<PricedPosition> = {}): PricedPosition {
  return { side: "no", yesBalance: 0, noBalance: 622_031_925, costBasis: 500_000_000, ...over };
}

describe("positionSideBalance / positionTokenPrice", () => {
  it("reads the balance on the position's own side", () => {
    expect(positionSideBalance(yesPosition())).toBe(7_347_884);
    expect(positionSideBalance(noPosition())).toBe(622_031_925);
  });

  it("prices YES at yesPrice and NO at 1 - yesPrice", () => {
    expect(positionTokenPrice("yes", 0.68)).toBeCloseTo(0.68);
    expect(positionTokenPrice("no", 0.68)).toBeCloseTo(0.32);
    expect(positionTokenPrice("yes", 1)).toBe(1);
    expect(positionTokenPrice("no", 1)).toBe(0);
    expect(positionTokenPrice("yes", 0)).toBe(0);
    expect(positionTokenPrice("no", 0)).toBe(1);
  });

  it("returns null without a live price, or for an out-of-range price", () => {
    expect(positionTokenPrice("yes", null)).toBeNull();
    expect(positionTokenPrice("yes", Number.NaN)).toBeNull();
    expect(positionTokenPrice("yes", 1.5)).toBeNull();
    expect(positionTokenPrice("no", -0.1)).toBeNull();
  });
});

describe("positionCurrentValueMicro / unrealizedPnlMicro", () => {
  it("values the user's Dec 3 YES position at the current YES price", () => {
    // 7.347884 YES at 0.70 -> 5,143,519 micro; cost 5,000,000 -> +143,519.
    expect(positionCurrentValueMicro(yesPosition(), 0.7)).toBe(5_143_519);
    expect(unrealizedPnlMicro(yesPosition(), 0.7)).toBe(143_519);
  });

  it("values the user's Dec 4 NO position at the current NO price", () => {
    // 622.031925 NO, YES price 0.20 -> NO price 0.80 -> 497,625,540 micro.
    expect(positionCurrentValueMicro(noPosition(), 0.2)).toBe(497_625_540);
    expect(unrealizedPnlMicro(noPosition(), 0.2)).toBe(497_625_540 - 500_000_000);
  });

  it("goes negative when the position is underwater", () => {
    expect(unrealizedPnlMicro(yesPosition(), 0.5)).toBe(3_673_942 - 5_000_000);
    // 622,031,925 x 0.1 in floating point lands just under .5, so the value
    // rounds to 62,203,192 (not the decimal 62,203,193).
    expect(unrealizedPnlMicro(noPosition(), 0.9)).toBe(62_203_192 - 500_000_000);
  });

  it("values a resolved position at its claimable payout", () => {
    // YES won: YES tokens pay 1 each, NO tokens pay 0.
    expect(positionCurrentValueMicro(yesPosition(), 1)).toBe(7_347_884);
    expect(unrealizedPnlMicro(yesPosition(), 1)).toBe(7_347_884 - 5_000_000);
    expect(positionCurrentValueMicro(noPosition(), 1)).toBe(0);
    expect(unrealizedPnlMicro(noPosition(), 1)).toBe(-500_000_000);
    // NO won: the reverse.
    expect(positionCurrentValueMicro(noPosition(), 0)).toBe(622_031_925);
    expect(unrealizedPnlMicro(noPosition(), 0)).toBe(622_031_925 - 500_000_000);
  });

  it("is zero at the entry price and null without a price", () => {
    // Entry price 5,000,000 / 7,347,884 = 0.6805...: value rounds to cost.
    expect(unrealizedPnlMicro(yesPosition(), 5_000_000 / 7_347_884)).toBe(0);
    expect(positionCurrentValueMicro(yesPosition(), null)).toBeNull();
    expect(unrealizedPnlMicro(noPosition(), null)).toBeNull();
  });
});

describe("totalUnrealizedPnlMicro", () => {
  it("sums priced positions and counts unpriced ones without guessing", () => {
    const positions = [yesPosition(), noPosition()];
    const total = totalUnrealizedPnlMicro(positions, (p) =>
      p.side === "yes" ? 0.7 : null,
    );
    expect(total.totalMicro).toBe(143_519);
    expect(total.unpricedCount).toBe(1);
  });

  it("totals both of the user's positions at plausible live prices", () => {
    const positions = [yesPosition(), noPosition()];
    const total = totalUnrealizedPnlMicro(positions, (p) =>
      p.side === "yes" ? 0.7 : 0.2,
    );
    expect(total.totalMicro).toBe(143_519 + (497_625_540 - 500_000_000));
    expect(total.unpricedCount).toBe(0);
  });

  it("is zero with no positions", () => {
    expect(totalUnrealizedPnlMicro([], () => 0.5)).toEqual({
      totalMicro: 0,
      unpricedCount: 0,
    });
  });
});
