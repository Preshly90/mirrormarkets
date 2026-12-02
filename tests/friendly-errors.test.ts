import { describe, expect, it, vi } from "vitest";
import {
  friendlyQuoteError,
  friendlyTradeError,
  MIN_SOL_FOR_FEES,
  NO_SOL_MESSAGE,
} from "@/lib/errors/friendly";

describe("friendlyTradeError", () => {
  it("maps the exact fee-payer simulation error to the no-SOL message", () => {
    const raw =
      "Transaction simulation failed: This account may not be used to pay transaction fees. " +
      "Logs: []. Catch the `SendTransactionError` and call `getLogs()` on it for full details.";
    const out = friendlyTradeError(new Error(raw), "trade");
    expect(out).toBe(NO_SOL_MESSAGE);
    expect(out).toContain("no SOL");
    expect(out).not.toContain("SendTransactionError");
    expect(out).not.toContain("getLogs");
    expect(out).not.toContain("Logs:");
  });

  it("maps the same failure wrapped in the component's prefix", () => {
    const raw =
      "Trade failed: Simulation failed. Message: Transaction simulation failed: " +
      "This account may not be used to pay transaction fees. Logs: [].";
    expect(friendlyTradeError(new Error(raw), "trade")).toBe(NO_SOL_MESSAGE);
  });

  it("maps a copy failure the same way, with copy wording in the fallback only", () => {
    const raw = "This account may not be used to pay transaction fees.";
    expect(friendlyTradeError(new Error(raw), "copy")).toBe(NO_SOL_MESSAGE);
  });

  it("maps SlippageExceeded to the price-moved message", () => {
    const out = friendlyTradeError(new Error("SlippageExceeded (6007)"), "trade");
    expect(out).toContain("price moved against you");
    expect(out).toContain("Nothing was spent");
    expect(out).not.toContain("6007");
  });

  it("maps an insufficient-balance failure to the top-up message", () => {
    const out = friendlyTradeError(new Error("insufficient balance for this trade"), "trade");
    expect(out).toContain("don't have enough play mUSDC");
  });

  it("maps a resolved/expired market to the market-ended message", () => {
    const out = friendlyTradeError(new Error("market is resolved or expired: no swaps"), "trade");
    expect(out).toContain("has ended");
    expect(out).toContain("Pick an active market");
  });

  it("never leaks raw dev text in the generic fallback", () => {
    const out = friendlyTradeError(new Error("Something exploded (code 1234)"), "trade");
    expect(out).toContain("Nothing was signed or spent");
    expect(out).not.toContain("1234");
    expect(out).not.toContain("exploded");
    const copyOut = friendlyTradeError(new Error("Something exploded (code 1234)"), "copy");
    expect(copyOut).toContain("your copy");
  });

  it("NO_SOL_MESSAGE tells the user how to fix it", () => {
    expect(NO_SOL_MESSAGE).toContain("pre-funded demo wallet");
    expect(NO_SOL_MESSAGE).toContain("Trader A");
    expect(MIN_SOL_FOR_FEES).toBe(0.002);
  });
});

describe("friendlyQuoteError", () => {
  it("maps an ended market to the market-ended message", () => {
    expect(friendlyQuoteError(new Error("market is resolved or expired: no swaps"))).toContain(
      "has ended",
    );
  });

  it("falls back to a refresh prompt without raw text", () => {
    const out = friendlyQuoteError(new Error("weird rpc failure 0x99"));
    expect(out).toContain("Refresh the page");
    expect(out).not.toContain("0x99");
  });

  it("does not spam console.warn assertions — warnings are expected, not failures", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    friendlyTradeError(new Error("boom"), "trade");
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
