/**
 * Claim settlement — pure math for recording a claimWinnings claim.
 *
 * `client.send.claimWinnings(market)` burns ALL of the wallet's YES and NO
 * tokens in that market (both sides, atomically) and pays 1 mUSDC per winning
 * token. The indexed positions for the market are therefore settled together:
 * the winning row pays out its winning-side balance, every row's balances and
 * cost basis go to zero, and each row's cost basis is realised (payout minus
 * cost on the winning row, minus cost on a losing row). A row already marked
 * claimed is left untouched, so re-recording the same claim is a no-op.
 */
export interface ClaimablePositionRow {
  id: string;
  side: "yes" | "no";
  yes_balance_micro: number;
  no_balance_micro: number;
  cost_basis_micro: number;
  realized_pnl_micro: number;
  claimed: boolean;
}

export interface ClaimSettlementUpdate {
  id: string;
  claimed: boolean;
  yes_balance_micro: number;
  no_balance_micro: number;
  cost_basis_micro: number;
  realized_pnl_micro: number;
}

export interface ClaimSettlement {
  /** mUSDC paid out: winning tokens × 1 mUSDC. 0 when nothing was winnable. */
  payoutMicro: number;
  /** Row updates to apply (only unclaimed rows). */
  updates: ClaimSettlementUpdate[];
}

export interface RebuiltPosition {
  yesBalance: number;
  noBalance: number;
  costBasis: number;
  realizedPnl: number;
}

/**
 * A position already settled by a claim must survive a stats recompute.
 * The recompute rebuilds balances from trades only, so without this it
 * resurrects the claimed tokens (balances back to pre-claim) and zeroes the
 * realised P&L the claim recorded. A claimed row keeps its settled state:
 * zero balances, zero cost basis, and the realised P&L from the claim.
 */
export function settleRebuiltPosition(
  rebuilt: RebuiltPosition,
  existing: ClaimablePositionRow | null | undefined,
): RebuiltPosition {
  if (!existing || !existing.claimed) return rebuilt;
  return {
    yesBalance: 0,
    noBalance: 0,
    costBasis: 0,
    realizedPnl: existing.realized_pnl_micro,
  };
}

/**
 * Settle all unclaimed position rows for one wallet+market after a verified
 * claimWinnings transaction. `winningSide`: 1 = YES won, 2 = NO won, 0 =
 * unresolved (no payout — returns null).
 */
export function computeClaimSettlement(
  rows: ClaimablePositionRow[],
  winningSide: 0 | 1 | 2,
): ClaimSettlement | null {
  if (winningSide === 0) return null;
  const unclaimed = rows.filter((r) => !r.claimed);
  if (unclaimed.length === 0) return null;
  let payoutMicro = 0;
  const updates: ClaimSettlementUpdate[] = unclaimed.map((r) => {
    const winningBalance = winningSide === 1 ? r.yes_balance_micro : r.no_balance_micro;
    // Only the row whose side won pays out; the other side's tokens burn
    // worthless. (A row only ever holds its own side's tokens — see
    // /api/trades/record — but the balance lookup stays side-aware.)
    const payout = r.side === (winningSide === 1 ? "yes" : "no") ? winningBalance : 0;
    payoutMicro += payout;
    return {
      id: r.id,
      claimed: true,
      yes_balance_micro: 0,
      no_balance_micro: 0,
      cost_basis_micro: 0,
      realized_pnl_micro: r.realized_pnl_micro + (payout - r.cost_basis_micro),
    };
  });
  if (payoutMicro <= 0) return null;
  return { payoutMicro, updates };
}
