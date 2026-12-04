import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  oracleSettlementStatus,
  resolveOracleAsset,
} from "@/components/OracleSettlementPanel";

// Regression (§4.2): the panel used to show a "Refund-pending" status once
// the settle timeout passed, implying a refund was coming. No on-chain
// refund instruction exists for a plain pm-AMM market — the only exit for
// an unresolvable market is redeem_pair, which needs a YES+NO pair and is
// not a refund for one-sided holders. The timeout state is now named
// honestly, and the copy says so.
//
// Regression (§4.3): an unknown/missing asset symbol used to silently
// render as SOL (feed + price + target all labelled SOL/USD). Unknown
// symbols must now render as "unknown asset", never as SOL.

const PANEL_SRC = readFileSync(
  "src/components/OracleSettlementPanel.tsx",
  "utf8",
);
const ARCH_SRC = readFileSync(
  "docs/ORACLE_SETTLEMENT_ARCHITECTURE.md",
  "utf8",
);

describe("oracleSettlementStatus — no refund state exists", () => {
  const endTs = 1_000_000;
  const timeout = 604_800;

  it("returns 'settled' for a settled market regardless of time", () => {
    expect(
      oracleSettlementStatus("settled", endTs, timeout, endTs + timeout + 1),
    ).toBe("settled");
  });

  it("returns 'settlement-failed' for a failed market", () => {
    expect(
      oracleSettlementStatus(
        "settlement_failed",
        endTs,
        timeout,
        endTs + timeout + 1,
      ),
    ).toBe("settlement-failed");
  });

  it("returns 'timeout' — never 'refund-pending' — once the timeout passes", () => {
    expect(oracleSettlementStatus("pending", endTs, timeout, endTs + timeout)).toBe(
      "timeout",
    );
    expect(
      oracleSettlementStatus("pending", endTs, timeout, endTs + timeout + 86_400),
    ).toBe("timeout");
  });

  it("returns 'pending' before the timeout", () => {
    expect(
      oracleSettlementStatus("pending", endTs, timeout, endTs + timeout - 1),
    ).toBe("pending");
    expect(oracleSettlementStatus("pending", endTs, timeout, endTs)).toBe(
      "pending",
    );
  });

  it("the status vocabulary contains no refund wording", () => {
    for (const status of ["pending", "settled", "settlement_failed"]) {
      const label = oracleSettlementStatus(status, endTs, timeout, endTs + timeout + 1);
      expect(label).not.toMatch(/refund/i);
    }
    expect(oracleSettlementStatus("pending", endTs, timeout, endTs + timeout)).not.toMatch(
      /refund/i,
    );
  });
});

describe("resolveOracleAsset — unknown symbols are never silently SOL", () => {
  it("resolves the three known feed assets", () => {
    expect(resolveOracleAsset("SOL")).toBe("SOL");
    expect(resolveOracleAsset("BTC")).toBe("BTC");
    expect(resolveOracleAsset("ETH")).toBe("ETH");
  });

  it("returns null for a missing symbol", () => {
    expect(resolveOracleAsset(null)).toBeNull();
    expect(resolveOracleAsset(undefined)).toBeNull();
    expect(resolveOracleAsset("")).toBeNull();
  });

  it("returns null for an unknown symbol instead of defaulting to SOL", () => {
    expect(resolveOracleAsset("DOGE")).toBeNull();
    expect(resolveOracleAsset("XRP")).toBeNull();
    // Case-sensitive: a lowercase symbol is not a known asset either.
    expect(resolveOracleAsset("sol")).toBeNull();
  });
});

describe("OracleSettlementPanel copy — honest about refunds and unknown assets", () => {
  it("contains no 'refund-pending' status or label anywhere", () => {
    expect(PANEL_SRC).not.toContain("refund-pending");
    expect(PANEL_SRC).not.toContain("Refund-pending");
  });

  it("has no silent SOL fallback for the asset or the feed", () => {
    expect(PANEL_SRC).not.toContain('?? "SOL"');
    expect(PANEL_SRC).not.toContain("?? PYTH_FEEDS.SOL");
    expect(PANEL_SRC).toContain('resolveOracleAsset');
    expect(PANEL_SRC).toContain("Unknown asset");
  });

  it("labels the timeout state 'Settlement timed out'", () => {
    expect(PANEL_SRC).toContain('timeout: "Settlement timed out"');
  });

  it("timeout copy says there is no refund and redeem_pair is pair-recovery only", () => {
    expect(PANEL_SRC).toContain("there is no refund");
    expect(PANEL_SRC).toContain("does not refund one-sided holders");
    expect(PANEL_SRC).toContain("1 YES + 1 NO → 1 mUSDC");
  });

  it("settlement-failed copy says there is no refund", () => {
    expect(PANEL_SRC).toContain(
      "The market cannot be\n          resolved and there is no refund",
    );
  });

  it("the architecture doc no longer promises a Refund-pending state", () => {
    expect(ARCH_SRC).not.toContain("Refund-pending");
    expect(ARCH_SRC).toContain("Settlement timed out");
  });
});
