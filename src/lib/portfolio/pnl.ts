/**
 * Portfolio P&L — pure mark-to-market math for indexed positions.
 *
 * A position row holds the tokens bought on one side (YES or NO) and the
 * mUSDC cost basis paid for them. Its current value is the balance at the
 * market's CURRENT price: a YES token is worth `yesPrice`, a NO token
 * `1 - yesPrice` (yesPrice in [0,1]; 1/0 once resolved, so a resolved
 * position values at its claimable 1 mUSDC per winning token and 0 per
 * losing token). Unrealized P&L = current value − cost basis.
 *
 * Realized P&L is NOT computed here — the ledger (record_trade, migration
 * 0007) maintains `realized_pnl_micro` on sells, and this file only reads it.
 * Prices come from the live market list (useMarkets); a position whose
 * market is not in that list has no current price and values as null —
 * never as a guessed price.
 */

export interface PricedPosition {
  side: "yes" | "no";
  yesBalance: number;
  noBalance: number;
  costBasis: number;
}

/** Tokens held on the position's side (the other side's balance is 0). */
export function positionSideBalance(p: PricedPosition): number {
  return p.side === "yes" ? p.yesBalance : p.noBalance;
}

/** Price of one token on the position's side, or null when unpriced. */
export function positionTokenPrice(side: "yes" | "no", yesPrice: number | null): number | null {
  if (yesPrice === null || !Number.isFinite(yesPrice)) return null;
  const price = side === "yes" ? yesPrice : 1 - yesPrice;
  if (price < 0 || price > 1) return null;
  return price;
}

/**
 * Current value of the position in raw micro-units, or null when the
 * market has no live price. Rounds to whole micro-units (token amounts
 * are integers; the price is a float).
 */
export function positionCurrentValueMicro(
  p: PricedPosition,
  yesPrice: number | null,
): number | null {
  const price = positionTokenPrice(p.side, yesPrice);
  if (price === null) return null;
  return Math.round(positionSideBalance(p) * price);
}

/** Unrealized P&L in raw micro-units (value now − cost basis), or null when unpriced. */
export function unrealizedPnlMicro(
  p: PricedPosition,
  yesPrice: number | null,
): number | null {
  const value = positionCurrentValueMicro(p, yesPrice);
  if (value === null) return null;
  return value - p.costBasis;
}

export interface UnrealizedTotal {
  /** Sum over priced positions only. */
  totalMicro: number;
  /** Positions that could not be priced (market not in the live list). */
  unpricedCount: number;
}

/** Total unrealized P&L over priced positions; unpriced ones are counted, not guessed. */
export function totalUnrealizedPnlMicro<T extends PricedPosition>(
  positions: T[],
  yesPriceFor: (p: T) => number | null,
): UnrealizedTotal {
  let totalMicro = 0;
  let unpricedCount = 0;
  for (const p of positions) {
    const pnl = unrealizedPnlMicro(p, yesPriceFor(p));
    if (pnl === null) {
      unpricedCount += 1;
    } else {
      totalMicro += pnl;
    }
  }
  return { totalMicro, unpricedCount };
}
