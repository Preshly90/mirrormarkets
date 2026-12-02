import { describe, expect, it } from "vitest";
import { MICRO_PER_USDC, human, micro, toHuman, toMicro } from "@/lib/predict/units";

describe("units", () => {
  it("5 mUSDC = 5_000_000 micro-units", () => {
    expect(toMicro(human(5))).toBe(5_000_000);
    expect(toMicro(5)).toBe(5_000_000);
    expect(MICRO_PER_USDC).toBe(1_000_000);
  });

  it("toMicro/toHuman round-trip", () => {
    for (const h of [0, 0.1, 1, 2.5, 5, 25, 100, 1000]) {
      expect(toHuman(toMicro(h))).toBeCloseTo(h, 6);
    }
    expect(toHuman(micro(5_000_000))).toBe(5);
    expect(toHuman(micro(100_000))).toBe(0.1);
  });

  it("micro() rejects fractional values", () => {
    expect(() => micro(1.5)).toThrow(/integer/);
    expect(() => micro(0.000001)).toThrow(/integer/);
    expect(() => micro(Number.NaN)).toThrow();
    expect(micro(0)).toBe(0);
  });

  it("human() rejects negatives", () => {
    expect(() => human(-1)).toThrow();
    expect(human(0)).toBe(0);
  });

  it("toMicro floors to whole micro-units", () => {
    // 0.0000005 mUSDC is half a micro-unit: floors to 0.
    expect(toMicro(0.0000005)).toBe(0);
    expect(toMicro(1.9999999)).toBe(1_999_999);
  });
});
