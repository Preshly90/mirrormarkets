/**
 * Trader metrics + portfolio math (Task 5). Pure functions over VERIFIED
 * trades and positions. Never fabricate: every input is a trade the server
 * verified on-chain, and every output carries its sample size.
 *
 * Accuracy counts ONLY resolved markets. Accuracy != profitability.
 * A prediction is "correct" when the trader bought the side that won.
 * Realized P&L comes from claims/sells; unrealized P&L is mark-to-market at
 * the current YES/NO price. ROI = realized P&L / total staked.
 */
export interface VerifiedTrade {
  marketId: number;
  side: "yes" | "no";
  /** mUSDC paid in, raw micro-units. */
  amountMicro: number;
  /** Execution price in bps (0..10000). */
  priceBps: number;
  category: string;
  /** Resolution of the market this trade was on (null = unresolved). */
  winningSide: 0 | 1 | 2 | null;
  /** mUSDC received back from a sell or claim, raw micro-units (0 if still held). */
  returnedMicro: number;
  createdAt: string; // ISO
}

export interface TraderMetrics {
  resolvedCount: number;
  correctCount: number;
  /** Null until resolvedCount >= 5 (minimum sample). */
  accuracyBps: number | null;
  realizedPnlMicro: number;
  totalStakedMicro: number;
  /** Null until totalStaked > 0. */
  roiBps: number | null;
  avgPositionMicro: number;
  maxDrawdownBps: number | null;
  tradesCount: number;
  byCategory: Record<string, { resolved: number; correct: number; pnlMicro: number }>;
  window7d: WindowStats;
  window30d: WindowStats;
  window90d: WindowStats;
  sampleSufficient: boolean;
}

export interface WindowStats {
  trades: number;
  resolved: number;
  correct: number;
  pnlMicro: number;
}

export const MIN_RESOLVED_FOR_ACCURACY = 5;

function emptyWindow(): WindowStats {
  return { trades: 0, resolved: 0, correct: 0, pnlMicro: 0 };
}

function tradePnl(t: VerifiedTrade): number {
  // Realized only when the position was closed (returned > 0) or the market resolved.
  // For an open position on a resolved market, the claim value is 1 mUSDC per winning token.
  // The caller supplies returnedMicro; for resolved-but-unclaimed holdings the
  // portfolio layer adds the claimable amount separately (see computePortfolio).
  return t.returnedMicro - t.amountMicro;
}

function isCorrect(t: VerifiedTrade): boolean | null {
  if (t.winningSide === null || t.winningSide === 0) return null;
  return (t.winningSide === 1 && t.side === "yes") || (t.winningSide === 2 && t.side === "no");
}

export function computeTraderMetrics(trades: VerifiedTrade[], now = new Date()): TraderMetrics {
  const byCategory: TraderMetrics["byCategory"] = {};
  const w7 = emptyWindow();
  const w30 = emptyWindow();
  const w90 = emptyWindow();
  let resolvedCount = 0;
  let correctCount = 0;
  let realizedPnlMicro = 0;
  let totalStakedMicro = 0;
  let maxDrawdownBps: number | null = null;

  // Equity curve for max drawdown: cumulative realized P&L in trade order.
  const sorted = [...trades].sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
  );
  let peak = 0;
  let equity = 0;
  let worstDrawdown = 0;

  for (const t of sorted) {
    totalStakedMicro += t.amountMicro;
    const correct = isCorrect(t);
    const cat = (byCategory[t.category] ??= { resolved: 0, correct: 0, pnlMicro: 0 });
    if (correct !== null) {
      resolvedCount++;
      cat.resolved++;
      if (correct) {
        correctCount++;
        cat.correct++;
      }
    }
    // Only count P&L as realized when money came back (sell/claim) or the
    // market resolved and the position is closed. Open positions on live
    // markets are unrealized and excluded here.
    const closed = t.returnedMicro > 0 || correct !== null;
    if (closed) {
      const pnl = tradePnl(t);
      realizedPnlMicro += pnl;
      cat.pnlMicro += pnl;
      equity += pnl;
      peak = Math.max(peak, equity);
      worstDrawdown = Math.min(worstDrawdown, equity - peak);
    }
    const ageMs = now.getTime() - new Date(t.createdAt).getTime();
    const dayMs = 86_400_000;
    for (const [w, days] of [
      [w7, 7],
      [w30, 30],
      [w90, 90],
    ] as const) {
      if (ageMs <= days * dayMs) {
        w.trades++;
        if (correct !== null) {
          w.resolved++;
          if (correct) w.correct++;
        }
        if (closed) w.pnlMicro += tradePnl(t);
      }
    }
  }
  if (trades.length > 0 && totalStakedMicro > 0) {
    maxDrawdownBps = Math.round((-worstDrawdown / totalStakedMicro) * 10_000);
  }
  const accuracyBps =
    resolvedCount >= MIN_RESOLVED_FOR_ACCURACY
      ? Math.round((correctCount / resolvedCount) * 10_000)
      : null;
  const roiBps =
    totalStakedMicro > 0 ? Math.round((realizedPnlMicro / totalStakedMicro) * 10_000) : null;

  return {
    resolvedCount,
    correctCount,
    accuracyBps,
    realizedPnlMicro,
    totalStakedMicro,
    roiBps,
    avgPositionMicro:
      trades.length > 0 ? Math.round(totalStakedMicro / trades.length) : 0,
    maxDrawdownBps,
    tradesCount: trades.length,
    byCategory,
    window7d: w7,
    window30d: w30,
    window90d: w90,
    sampleSufficient: resolvedCount >= MIN_RESOLVED_FOR_ACCURACY,
  };
}

export interface PositionInput {
  marketId: number;
  side: "yes" | "no";
  /** Token balance held, raw micro-units. */
  balanceMicro: number;
  costBasisMicro: number;
  /** Current price of the held side in [0,1]. */
  currentPrice: number;
  resolved: boolean;
  winningSide: 0 | 1 | 2 | null;
}

export interface PortfolioSummary {
  totalExposureMicro: number;
  unrealizedPnlMicro: number;
  realizedPnlMicro: number;
  claimableMicro: number;
  openPositions: number;
}

/** Mark-to-market portfolio from positions. Claimable = winning tokens × 1 mUSDC. */
export function computePortfolio(positions: PositionInput[]): PortfolioSummary {
  let totalExposureMicro = 0;
  let unrealizedPnlMicro = 0;
  let claimableMicro = 0;
  let openPositions = 0;
  for (const p of positions) {
    if (p.balanceMicro <= 0) continue;
    openPositions++;
    totalExposureMicro += p.costBasisMicro;
    if (p.resolved && p.winningSide !== null && p.winningSide !== 0) {
      const won =
        (p.winningSide === 1 && p.side === "yes") ||
        (p.winningSide === 2 && p.side === "no");
      if (won) claimableMicro += p.balanceMicro; // 1 mUSDC per winning token
      unrealizedPnlMicro += (won ? p.balanceMicro : 0) - p.costBasisMicro;
    } else {
      const markValue = Math.round(p.balanceMicro * p.currentPrice);
      unrealizedPnlMicro += markValue - p.costBasisMicro;
    }
  }
  return {
    totalExposureMicro,
    unrealizedPnlMicro,
    realizedPnlMicro: 0, // realized P&L comes from computeTraderMetrics (closed trades)
    claimableMicro,
    openPositions,
  };
}
