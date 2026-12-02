import { describe, expect, it } from "vitest";
import {
  directionOf,
  easeOutCubic,
  interpolateValue,
  newFeedItemIds,
  prefersReducedMotion,
  tickerItems,
  type TickerItem,
} from "@/lib/animation";
import type { MarketView } from "@/lib/predict/markets";
import type { FeedItem } from "@/hooks/useFeed";

/** Minimal MarketView stub — only the fields tickerItems reads. */
function view(over: Partial<MarketView>): MarketView {
  return {
    marketId: 1,
    name: "Will BTC top $200k?",
    status: "active",
    yesPrice: 0.5,
    liquidityMicro: 1_000_000,
    category: "Crypto",
    endTs: 0,
    pda: undefined,
    authority: "",
    state: undefined,
    account: undefined,
    ...over,
  } as unknown as MarketView;
}

function feedItem(id: string): FeedItem {
  return {
    id,
    signature: "sig",
    walletAddress: "wallet",
    username: null,
    marketId: 1,
    marketName: "M",
    side: "yes",
    amountMicro: 1_000_000,
    priceBps: 5000,
    isCopy: false,
    createdAt: new Date().toISOString(),
  };
}

describe("easeOutCubic", () => {
  it("starts at 0 and lands at 1", () => {
    expect(easeOutCubic(0)).toBe(0);
    expect(easeOutCubic(1)).toBe(1);
  });

  it("is fast early, gentle late (0.5 -> 0.875)", () => {
    expect(easeOutCubic(0.5)).toBeCloseTo(0.875, 10);
  });

  it("clamps outside [0, 1]", () => {
    expect(easeOutCubic(-0.5)).toBe(0);
    expect(easeOutCubic(2)).toBe(1);
  });

  it("is monotonically increasing", () => {
    let prev = -Infinity;
    for (let t = 0; t <= 1; t += 0.05) {
      const v = easeOutCubic(t);
      expect(v).toBeGreaterThanOrEqual(prev);
      prev = v;
    }
  });
});

describe("interpolateValue", () => {
  it("returns `from` at 0ms and `to` at/past the duration", () => {
    expect(interpolateValue(10, 20, 0, 350)).toBe(10);
    expect(interpolateValue(10, 20, 350, 350)).toBe(20);
    expect(interpolateValue(10, 20, 9999, 350)).toBe(20);
  });

  it("eases (midpoint is past halfway for an ease-out)", () => {
    const mid = interpolateValue(0, 100, 175, 350);
    expect(mid).toBeGreaterThan(50);
    expect(mid).toBeLessThan(100);
  });

  it("handles a zero/negative duration by jumping to `to`", () => {
    expect(interpolateValue(10, 20, 0, 0)).toBe(20);
    expect(interpolateValue(10, 20, 0, -5)).toBe(20);
  });

  it("returns `to` for non-finite inputs", () => {
    expect(interpolateValue(Number.NaN, 20, 100, 350)).toBe(20);
    expect(interpolateValue(10, Number.NaN, 100, 350)).toBeNaN();
  });

  it("works downward as well as upward", () => {
    expect(interpolateValue(80, 20, 350, 350)).toBe(20);
    expect(interpolateValue(80, 20, 175, 350)).toBeLessThan(80);
    expect(interpolateValue(80, 20, 175, 350)).toBeGreaterThan(20);
  });
});

describe("directionOf", () => {
  it("is 'none' with no previous reading — never invent a trend", () => {
    expect(directionOf(null, 5)).toBe("none");
    expect(directionOf(undefined, 5)).toBe("none");
    expect(directionOf(Number.NaN, 5)).toBe("none");
  });

  it("reports up / down / same from two real readings", () => {
    expect(directionOf(1, 2)).toBe("up");
    expect(directionOf(2, 1)).toBe("down");
    expect(directionOf(2, 2)).toBe("same");
  });
});

describe("tickerItems", () => {
  it("returns an empty list for no markets", () => {
    expect(tickerItems([])).toEqual([]);
  });

  it("maps name, YES pct and market link", () => {
    const [item]: TickerItem[] = tickerItems([view({ marketId: 42, name: "SOL > $300?", yesPrice: 0.512 })]);
    expect(item.key).toBe("42");
    expect(item.label).toBe("SOL > $300?");
    expect(item.yesPct).toBeCloseTo(51.2, 10);
    expect(item.href).toBe("/market/42");
  });

  it("puts active markets before expired/resolved, then by liquidity", () => {
    const items = tickerItems([
      view({ marketId: 1, status: "resolved", liquidityMicro: 9_000_000 }),
      view({ marketId: 2, status: "active", liquidityMicro: 1_000_000 }),
      view({ marketId: 3, status: "active", liquidityMicro: 5_000_000 }),
    ]);
    expect(items.map((i) => i.key)).toEqual(["3", "2", "1"]);
  });

  it("caps the strip at 12 and clamps YES pct to [0, 100]", () => {
    const many = Array.from({ length: 15 }, (_, i) =>
      view({ marketId: i, yesPrice: i === 0 ? 1.5 : i === 1 ? -0.2 : 0.5 }),
    );
    const items = tickerItems(many);
    expect(items).toHaveLength(12);
    for (const item of items) {
      expect(item.yesPct).toBeGreaterThanOrEqual(0);
      expect(item.yesPct).toBeLessThanOrEqual(100);
    }
  });
});

describe("newFeedItemIds", () => {
  it("returns only ids not seen before (no whole-list re-animation)", () => {
    const prev = new Set(["a", "b"]);
    expect(newFeedItemIds(prev, [feedItem("a"), feedItem("b")])).toEqual([]);
    expect(newFeedItemIds(prev, [feedItem("c"), feedItem("a"), feedItem("d")])).toEqual(["c", "d"]);
  });

  it("treats everything as new on first mount (empty seen set)", () => {
    expect(newFeedItemIds(new Set(), [feedItem("a"), feedItem("b")])).toEqual(["a", "b"]);
  });
});

describe("prefersReducedMotion", () => {
  it("is false in node (no window) — never crashes server-side", () => {
    expect(prefersReducedMotion()).toBe(false);
  });
});
