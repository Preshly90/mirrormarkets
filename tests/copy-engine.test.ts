import { describe, expect, it } from "vitest";
import {
  calcCopyAmount,
  copyIdempotencyKey,
  evaluateCopy,
  type CopyContext,
  type CopySettings,
} from "@/lib/copy/engine";

const SETTINGS: CopySettings = {
  copyRatioBps: 5000, // 50%
  maxPerTradeMicro: 5_000_000, // 5 mUSDC
  maxExposureMicro: 25_000_000, // 25 mUSDC
  minTradeMicro: 100_000, // 0.1 mUSDC
  categories: ["Crypto"],
  enabled: true,
};

function ctx(over: Partial<CopyContext> = {}): CopyContext {
  return {
    leaderAmountMicro: 20_000_000, // 20 mUSDC
    leaderSide: "yes",
    marketCategory: "Crypto",
    marketStatus: "active",
    followerBalanceMicro: 100_000_000,
    currentExposureMicro: 0,
    ...over,
  };
}

describe("calcCopyAmount", () => {
  it("50% of 20 mUSDC = 10, capped to the 5 mUSDC max per trade", () => {
    expect(calcCopyAmount(20_000_000, SETTINGS, 0)).toBe(5_000_000);
  });

  it("50% of 4 mUSDC = 2 mUSDC (under the cap)", () => {
    expect(calcCopyAmount(4_000_000, SETTINGS, 0)).toBe(2_000_000);
  });

  it("exposure cap binds: 23 mUSDC already exposed leaves 2 mUSDC", () => {
    expect(calcCopyAmount(20_000_000, SETTINGS, 23_000_000)).toBe(2_000_000);
  });

  it("zero when exposure is exhausted", () => {
    expect(calcCopyAmount(20_000_000, SETTINGS, 25_000_000)).toBe(0);
    expect(calcCopyAmount(20_000_000, SETTINGS, 99_000_000)).toBe(0);
  });

  it("zero leader amount copies zero", () => {
    expect(calcCopyAmount(0, SETTINGS, 0)).toBe(0);
  });
});

describe("evaluateCopy", () => {
  it("eligible for the demo preset on a live Crypto market", () => {
    const r = evaluateCopy(SETTINGS, ctx());
    expect(r.eligible).toBe(true);
    expect(r.proposedAmountMicro).toBe(5_000_000);
    expect(r.reasons).toEqual([]);
  });

  it("rejects disabled copy settings", () => {
    const r = evaluateCopy({ ...SETTINGS, enabled: false }, ctx());
    expect(r.eligible).toBe(false);
    expect(r.reasons.join(" ")).toMatch(/disabled/i);
  });

  it("rejects expired and resolved markets", () => {
    for (const marketStatus of ["expired", "resolved"] as const) {
      const r = evaluateCopy(SETTINGS, ctx({ marketStatus }));
      expect(r.eligible).toBe(false);
      expect(r.reasons.join(" ")).toMatch(new RegExp(marketStatus));
    }
  });

  it("rejects a market category outside the allow-list", () => {
    const r = evaluateCopy(SETTINGS, ctx({ marketCategory: "Sports" }));
    expect(r.eligible).toBe(false);
    expect(r.reasons.join(" ")).toMatch(/Sports/);
  });

  it("rejects insufficient follower balance", () => {
    const r = evaluateCopy(SETTINGS, ctx({ followerBalanceMicro: 1_000_000 }));
    expect(r.eligible).toBe(false);
    expect(r.reasons.join(" ")).toMatch(/balance/i);
  });

  it("rejects when the proposed size is below the minimum trade", () => {
    const r = evaluateCopy(SETTINGS, ctx({ leaderAmountMicro: 100_000 }));
    // 50% of 0.1 mUSDC = 0.05 mUSDC = 50_000 micro < 100_000 min.
    expect(r.eligible).toBe(false);
    expect(r.proposedAmountMicro).toBe(50_000);
  });
});

describe("copyIdempotencyKey", () => {
  it("is deterministic and unique per leader trade + follower", () => {
    expect(copyIdempotencyKey("trade-1", "follower-a")).toBe("trade-1:follower-a");
    expect(copyIdempotencyKey("trade-1", "follower-a")).toBe(
      copyIdempotencyKey("trade-1", "follower-a"),
    );
    expect(copyIdempotencyKey("trade-1", "follower-b")).not.toBe(
      copyIdempotencyKey("trade-1", "follower-a"),
    );
  });
});
