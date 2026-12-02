import { describe, expect, it } from "vitest";
import { validateCopyExecution, type CopyPreExecutionInput } from "@/lib/copy/validation";

function input(over: Partial<CopyPreExecutionInput> = {}): CopyPreExecutionInput {
  return {
    marketStatus: "active",
    proposedAmountMicro: 2_000_000 as never,
    minTradeMicro: 100_000,
    followerBalanceMicro: 10_000_000,
    remainingExposureMicro: 25_000_000,
    quoteFresh: true,
    alreadyExecuted: false,
    copyEnabled: true,
    ...over,
  };
}

describe("validateCopyExecution", () => {
  it("passes a clean pre-execution check", () => {
    const r = validateCopyExecution(input());
    expect(r.ok).toBe(true);
    expect(r.failures).toEqual([]);
  });

  it("rejects a stale quote", () => {
    const r = validateCopyExecution(input({ quoteFresh: false }));
    expect(r.ok).toBe(false);
    expect(r.failures.join(" ")).toMatch(/stale/i);
  });

  it("rejects an already-executed copy event", () => {
    const r = validateCopyExecution(input({ alreadyExecuted: true }));
    expect(r.ok).toBe(false);
    expect(r.failures.join(" ")).toMatch(/already been executed/i);
  });

  it("rejects expired and resolved markets", () => {
    for (const marketStatus of ["expired", "resolved"] as const) {
      const r = validateCopyExecution(input({ marketStatus }));
      expect(r.ok).toBe(false);
      expect(r.failures.join(" ")).toMatch(new RegExp(marketStatus));
    }
  });

  it("rejects over-exposure and insufficient balance", () => {
    expect(validateCopyExecution(input({ remainingExposureMicro: 1_000_000 })).ok).toBe(false);
    expect(validateCopyExecution(input({ followerBalanceMicro: 1_000_000 })).ok).toBe(false);
  });

  it("rejects a proposed amount below the minimum trade", () => {
    const r = validateCopyExecution(input({ proposedAmountMicro: 50_000 as never }));
    expect(r.ok).toBe(false);
    expect(r.failures.join(" ")).toMatch(/minimum/i);
  });

  it("rejects disabled copy trading", () => {
    const r = validateCopyExecution(input({ copyEnabled: false }));
    expect(r.ok).toBe(false);
    expect(r.failures.join(" ")).toMatch(/disabled/i);
  });

  it("accumulates multiple failures at once", () => {
    const r = validateCopyExecution(
      input({ quoteFresh: false, alreadyExecuted: true, copyEnabled: false }),
    );
    expect(r.failures.length).toBe(3);
  });
});
