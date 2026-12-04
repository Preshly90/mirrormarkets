import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  oracleSettlementStatus,
  resolveOracleAsset,
} from "@/components/OracleSettlementPanel";

// Regression (§4.2, Phase 1): the panel used to show a "Refund-pending"
// status once the settle timeout passed, implying a refund was coming. No
// on-chain refund instruction existed for a plain pm-AMM market — the only
// exit for an unresolvable market was redeem_pair, which needs a YES+NO
// pair and is not a refund for one-sided holders. The timeout state was
// then named honestly, and the copy said so.
//
// Phase 2: a REAL on-chain refund now exists (claim_refund, §4.2) —
// creator-funded escrow, claimable only when the market never settled
// AND (dispute upheld OR settle timeout passed) AND the wallet holds
// tokens AND the escrow still holds funds AND the wallet has not claimed
// before. The panel now resolves that rule (resolveRefundUiState in
// oracle.ts) and shows a refund affordance ONLY in the eligible state.
// The tests below assert the new copy; the old "there is no refund"
// wording is gone because it is no longer true for escrow-funded markets.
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

describe("oracleSettlementStatus — timeout is a time state, not a refund state", () => {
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

  it("has a dedicated refund section that shows an affordance only when eligible", () => {
    expect(PANEL_SRC).toContain("Refund status");
    expect(PANEL_SRC).toContain("A refund is available for this wallet");
    expect(PANEL_SRC).toContain("Claim refund");
    // The claim action is wired to the live Phase 2 program (deployed
    // 2026-12-04): the button builds the claim_refund instruction and
    // sends it with the connected wallet. The stale "opens once the
    // program is deployed" copy must be gone.
    expect(PANEL_SRC).toContain("buildClaimRefundInstruction");
    expect(PANEL_SRC).not.toContain("Refund claiming opens once the Phase 2 settlement program is deployed");
    expect(PANEL_SRC).not.toContain("it is not wired");
  });

  it("says plainly when no refund is possible: no escrow funded", () => {
    expect(PANEL_SRC).toContain("No refund is possible for this market");
    expect(PANEL_SRC).toContain("The creator funded no");
    expect(PANEL_SRC).toContain("refund escrow");
    expect(PANEL_SRC).toContain("1 YES + 1 NO → 1 mUSDC");
  });

  it("says plainly when no refund is open yet, and when a dispute blocks it", () => {
    expect(PANEL_SRC).toContain("No refund is open yet");
    expect(PANEL_SRC).toContain("A dispute is active for this market");
    expect(PANEL_SRC).toContain("settlement and refunds");
    expect(PANEL_SRC).toContain("are both paused");
    // Adjudication is a placeholder admin key — never marketed as an
    // independent third-party adjudicator.
    expect(PANEL_SRC).toContain("not by an");
    expect(PANEL_SRC).toContain("independent third-party adjudicator");
    expect(PANEL_SRC).not.toMatch(/independent third-party adjudication/i);
  });

  it("says a settled market can never be refunded", () => {
    expect(PANEL_SRC).toContain("A settled market can never be refunded");
  });

  it("says an already-claimed wallet cannot claim again", () => {
    expect(PANEL_SRC).toContain("You have already claimed a refund for this market");
    expect(PANEL_SRC).toContain("can only be claimed once per wallet");
  });

  it("never promises a refund while the status is unreadable or the wallet is unknown", () => {
    expect(PANEL_SRC).toContain("Refund status could not be read from the chain");
    expect(PANEL_SRC).toContain("Connect your wallet to check whether you can claim a refund");
  });

  it("settlement-failed copy no longer claims there is no refund — the market stays unsettled", () => {
    expect(PANEL_SRC).toContain(
      "The market\n          stays unsettled, so settlement can be retried",
    );
    expect(PANEL_SRC).not.toContain("there is no refund");
  });

  it("resolves refund eligibility through the §4.2 resolver, never inline guesses", () => {
    expect(PANEL_SRC).toContain("resolveRefundUiState");
    expect(PANEL_SRC).toContain("fetchRefundState");
  });

  it("the architecture doc no longer promises a Refund-pending state", () => {
    expect(ARCH_SRC).not.toContain("Refund-pending");
    expect(ARCH_SRC).toContain("Settlement timed out");
  });
});
