import { describe, expect, it } from "vitest";
import {
  computeClaimSettlement,
  settleRebuiltPosition,
  settleRebuiltPositionWithClaim,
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

  it("settles a losing-only position at zero payout: rows claimed, zeroed, loss realised (Finding 7)", () => {
    // The on-chain claim burned the losing tokens for 0 payout; the index
    // must still settle the rows instead of leaving the old position shown.
    const settlement = computeClaimSettlement(
      [row({ side: "no", no_balance_micro: 2_000_000, cost_basis_micro: 1_000_000 })],
      1,
    );
    expect(settlement?.payoutMicro).toBe(0);
    expect(settlement?.updates).toEqual([
      {
        id: "row-1",
        claimed: true,
        yes_balance_micro: 0,
        no_balance_micro: 0,
        cost_basis_micro: 0,
        realized_pnl_micro: -1_000_000, // 0 payout - 1,000,000 cost
      },
    ]);
  });

  it("a zero-payout settlement survives a later recompute (Finding 7 + settleRebuiltPosition)", () => {
    const settlement = computeClaimSettlement(
      [row({ side: "no", no_balance_micro: 2_000_000, cost_basis_micro: 1_000_000 })],
      1,
    );
    expect(settlement).not.toBeNull();
    // The settled row as stored after applying the settlement's update.
    const settledRow = row({
      side: "no",
      yes_balance_micro: 0,
      no_balance_micro: 0,
      cost_basis_micro: 0,
      realized_pnl_micro: settlement!.updates[0].realized_pnl_micro,
      claimed: true,
    });
    // A recompute rebuilds the pre-claim balance from the trades alone...
    const rebuilt = { yesBalance: 0, noBalance: 2_000_000, costBasis: 1_000_000, realizedPnl: 0 };
    // ...but the claimed row keeps its settled state: zeroed, loss kept.
    expect(settleRebuiltPosition(rebuilt, settledRow)).toEqual({
      yesBalance: 0,
      noBalance: 0,
      costBasis: 0,
      realizedPnl: -1_000_000,
    });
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

describe("settleRebuiltPositionWithClaim (Finding 8 claims table)", () => {
  const rebuilt = { yesBalance: 8_000_000, noBalance: 0, costBasis: 5_000_000, realizedPnl: 0 };

  it("with no claim row, delegates to the positions-row behaviour", () => {
    const claimed = row({ realized_pnl_micro: 3_000_000, claimed: true });
    expect(settleRebuiltPositionWithClaim(rebuilt, claimed, null)).toEqual({
      position: { yesBalance: 0, noBalance: 0, costBasis: 0, realizedPnl: 3_000_000 },
      claimed: true,
    });
    expect(settleRebuiltPositionWithClaim(rebuilt, row({ claimed: false }), null)).toEqual({
      position: rebuilt,
      claimed: false,
    });
  });

  it("a claim row settles an unclaimed positions row: payout minus rebuilt cost basis", () => {
    // The positions row was never marked claimed, but the claims table
    // proves the claim happened: tokens are gone, P&L = 8m - 5m.
    expect(
      settleRebuiltPositionWithClaim(rebuilt, row({ claimed: false }), 8_000_000),
    ).toEqual({
      position: { yesBalance: 0, noBalance: 0, costBasis: 0, realizedPnl: 3_000_000 },
      claimed: true,
    });
  });

  it("a claim row keeps an already-claimed row's recorded realised P&L", () => {
    const claimed = row({ realized_pnl_micro: 3_000_000, claimed: true });
    expect(settleRebuiltPositionWithClaim(rebuilt, claimed, 8_000_000)).toEqual({
      position: { yesBalance: 0, noBalance: 0, costBasis: 0, realizedPnl: 3_000_000 },
      claimed: true,
    });
  });

  it("a zero-payout claim row still settles (losing-only position, Finding 7)", () => {
    const losing = { yesBalance: 0, noBalance: 2_000_000, costBasis: 1_500_000, realizedPnl: 0 };
    expect(
      settleRebuiltPositionWithClaim(losing, row({ claimed: false }), 0),
    ).toEqual({
      position: { yesBalance: 0, noBalance: 0, costBasis: 0, realizedPnl: -1_500_000 },
      claimed: true,
    });
  });

  it("sell P&L already realised in the rebuild is kept on top of the claim", () => {
    const withSell = { ...rebuilt, realizedPnl: 500_000 };
    expect(
      settleRebuiltPositionWithClaim(withSell, row({ claimed: false }), 8_000_000),
    ).toEqual({
      position: { yesBalance: 0, noBalance: 0, costBasis: 0, realizedPnl: 3_500_000 },
      claimed: true,
    });
  });
});
