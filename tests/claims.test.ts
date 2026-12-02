import { describe, expect, it } from "vitest";
import {
  computeClaimSettlement,
  settleRebuiltPosition,
  type ClaimablePositionRow,
} from "../src/lib/claims";

function row(partial: Partial<ClaimablePositionRow>): ClaimablePositionRow {
  return {
    id: "row-1",
    side: "yes",
    yes_balance_micro: 0,
    no_balance_micro: 0,
    cost_basis_micro: 0,
    realized_pnl_micro: 0,
    claimed: false,
    ...partial,
  };
}

describe("computeClaimSettlement", () => {
  it("pays the winning row 1 mUSDC per winning token and zeroes it", () => {
    const settlement = computeClaimSettlement(
      [row({ id: "w", side: "yes", yes_balance_micro: 8_000_000, cost_basis_micro: 5_000_000 })],
      1,
    );
    expect(settlement?.payoutMicro).toBe(8_000_000);
    expect(settlement?.updates).toEqual([
      {
        id: "w",
        claimed: true,
        yes_balance_micro: 0,
        no_balance_micro: 0,
        cost_basis_micro: 0,
        realized_pnl_micro: 3_000_000, // 8,000,000 payout - 5,000,000 cost
      },
    ]);
  });

  it("burns the losing row worthless and realises its cost as a loss", () => {
    const settlement = computeClaimSettlement(
      [
        row({ id: "w", side: "yes", yes_balance_micro: 4_000_000, cost_basis_micro: 3_000_000 }),
        row({ id: "l", side: "no", no_balance_micro: 2_000_000, cost_basis_micro: 1_500_000 }),
      ],
      1,
    );
    expect(settlement?.payoutMicro).toBe(4_000_000);
    expect(settlement?.updates).toEqual([
      {
        id: "w",
        claimed: true,
        yes_balance_micro: 0,
        no_balance_micro: 0,
        cost_basis_micro: 0,
        realized_pnl_micro: 1_000_000,
      },
      {
        id: "l",
        claimed: true,
        yes_balance_micro: 0,
        no_balance_micro: 0,
        cost_basis_micro: 0,
        realized_pnl_micro: -1_500_000,
      },
    ]);
  });

  it("returns null for an unresolved market", () => {
    expect(
      computeClaimSettlement(
        [row({ side: "yes", yes_balance_micro: 1_000_000 })],
        0,
      ),
    ).toBeNull();
  });

  it("returns null when nothing is winnable", () => {
    // Losing side only: payout would be 0, so there is nothing to record.
    expect(
      computeClaimSettlement(
        [row({ side: "no", no_balance_micro: 2_000_000, cost_basis_micro: 1_000_000 })],
        1,
      ),
    ).toBeNull();
  });

  it("returns null when every row is already claimed", () => {
    expect(
      computeClaimSettlement(
        [row({ side: "yes", yes_balance_micro: 1_000_000, claimed: true })],
        1,
      ),
    ).toBeNull();
  });

  it("skips already-claimed rows and settles only the rest", () => {
    const settlement = computeClaimSettlement(
      [
        row({ id: "old", side: "yes", yes_balance_micro: 9_000_000, claimed: true }),
        row({ id: "new", side: "yes", yes_balance_micro: 2_000_000, cost_basis_micro: 2_000_000 }),
      ],
      1,
    );
    expect(settlement?.payoutMicro).toBe(2_000_000);
    expect(settlement?.updates.map((u) => u.id)).toEqual(["new"]);
  });
});

describe("settleRebuiltPosition", () => {
  it("keeps a claimed row settled: zero balances, realised P&L preserved", () => {
    const rebuilt = { yesBalance: 15_525_618, noBalance: 0, costBasis: 10_000_000, realizedPnl: 0 };
    const existing = row({
      yes_balance_micro: 0,
      cost_basis_micro: 0,
      realized_pnl_micro: 5_525_618,
      claimed: true,
    });
    expect(settleRebuiltPosition(rebuilt, existing)).toEqual({
      yesBalance: 0,
      noBalance: 0,
      costBasis: 0,
      realizedPnl: 5_525_618,
    });
  });

  it("leaves an unclaimed row untouched", () => {
    const rebuilt = { yesBalance: 8_549_956, noBalance: 0, costBasis: 5_000_000, realizedPnl: 0 };
    expect(settleRebuiltPosition(rebuilt, row({ claimed: false }))).toEqual(rebuilt);
    expect(settleRebuiltPosition(rebuilt, null)).toEqual(rebuilt);
  });
});
