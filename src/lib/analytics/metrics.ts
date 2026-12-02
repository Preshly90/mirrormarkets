/**
 * Trader metrics + portfolio math (Task 5). Pure functions over VERIFIED
 * trades and positions. Never fabricate: every input is a trade the server
 * verified on-chain, and every output carries its sample size.
 *
 * Accuracy counts ONLY resolved markets, ONE prediction per market — multiple
 * fills on the same market are a single prediction (see buildLedger). A
 * prediction is "correct" when the trader bought the side that won.
 * Realized P&L comes from the position ledger (src/lib/analytics/ledger.ts):
 * sells realise proceeds minus pro-rata cost basis, resolutions value
 * winning tokens at 1 mUSDC each and losing tokens at 0. ROI = realised
 * P&L / total USDC deployed — sell token amounts are never counted as stake.
 * Unrealized P&L is mark-to-market at the current YES/NO price.
 */
import { buildLedger, type LedgerTrade } from "./ledger";

export interface VerifiedTrade {
  marketId: number;
  side: "yes" | "no";
  /**
   * Buy: mUSDC paid in. Sell: outcome tokens sold. Raw micro-units.
   * The meaning depends on `direction` — the two must never be summed
   * together as if both were USDC (Finding 6).
   */
  amountMicro: number;
  /** Execution price in bps (0..10000). */
  priceBps: number;
  category: string;
  /** Resolution of the market this trade was on (null = unresolved). */
  winningSide: 0 | 1 | 2 | null;
  /**
   * Buy on a resolved winning market: expected outcome tokens out (= claim
   * value, 1 mUSDC per token). Sell: mUSDC proceeds received back.
   * 0 while the position is still held.
   */
  returnedMicro: number;
  createdAt: string; // ISO
  /**
   * "buy" (default for legacy rows): amountMicro is mUSDC in.
   * "sell": amountMicro is outcome tokens sold, returnedMicro is mUSDC
   * proceeds. Callers MUST pass "sell" for sell rows — without it a sell's
   * token amount is misread as USDC stake and its P&L is computed in mixed
   * units. The stats route maps the trades-table direction
   * (usdcToYes/usdcToNo -> buy, yesToUsdc/noToUsdc -> sell).
   */
  direction?: "buy" | "sell";
  /**
   * Outcome tokens received on a buy (expected_out_micro). When omitted,
   * the ledger falls back to returnedMicro for a winning buy (the route
   * sets it to expected token out there) and otherwise derives tokens from
   * priceBps (amount / price). Pass it explicitly whenever available —
   * the fallbacks are approximations.
   */
  tokensMicro?: number;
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

/** Map one verified trade row onto the ledger's explicit buy/sell units. */
function toLedgerTrade(t: VerifiedTrade): LedgerTrade {
  const direction = t.direction ?? "buy";
  if (direction === "sell") {
    return {
      marketId: t.marketId,
      side: t.side,
      direction: "sell",
      amountMicro: t.amountMicro, // outcome tokens sold
      outMicro: t.returnedMicro, // mUSDC proceeds
      winningSide: t.winningSide,
      category: t.category,
      createdAt: t.createdAt,
    };
  }
  const won =
    (t.winningSide === 1 && t.side === "yes") || (t.winningSide === 2 && t.side === "no");
  let tokensOut = t.tokensMicro;
  if (tokensOut === undefined) {
    if (won) {
      // The stats route sets returnedMicro to expected token out for a
      // correct buy, which equals the claim value at 1 mUSDC per token.
      tokensOut = t.returnedMicro;
    } else if (t.priceBps > 0 && t.priceBps <= 10_000) {
      tokensOut = Math.round((t.amountMicro * 10_000) / t.priceBps);
    } else {
      tokensOut = 0;
    }
  }
  return {
    marketId: t.marketId,
    side: t.side,
    direction: "buy",
    amountMicro: t.amountMicro, // mUSDC in
    outMicro: tokensOut, // outcome tokens received
    winningSide: t.winningSide,
    category: t.category,
    createdAt: t.createdAt,
  };
}

export function computeTraderMetrics(trades: VerifiedTrade[], now = new Date()): TraderMetrics {
  const ledger = buildLedger(trades.map(toLedgerTrade));
  const totalStakedMicro = ledger.totalDeployedMicro;
  const realizedPnlMicro = ledger.realizedPnlMicro;

  // Accuracy at the market/prediction level: one entry per market the wallet
  // bought into. A market is resolved when it resolved on-chain; correct
  // when the trader bought the winning side (fills are deduped — Trader A's
  // two fills on one market are ONE prediction, not two).
  interface MarketVerdict {
    resolved: boolean;
    correct: boolean;
    category: string;
    firstTradeAt: string;
  }
  const byMarket = new Map<number, MarketVerdict>();
  for (const pos of ledger.positions) {
    if (pos.deployedMicro <= 0) continue; // never bought here: no prediction
    const m = byMarket.get(pos.marketId) ?? {
      resolved: false,
      correct: false,
      category: pos.category,
      firstTradeAt: pos.firstTradeAt,
    };
    if (pos.resolved) m.resolved = true;
    if (pos.won) m.correct = true;
    if (pos.firstTradeAt < m.firstTradeAt) m.firstTradeAt = pos.firstTradeAt;
    byMarket.set(pos.marketId, m);
  }
  let resolvedCount = 0;
  let correctCount = 0;
  for (const m of byMarket.values()) {
    if (m.resolved) {
      resolvedCount++;
      if (m.correct) correctCount++;
    }
  }

  const byCategory: TraderMetrics["byCategory"] = {};
  for (const m of byMarket.values()) {
    const cat = (byCategory[m.category] ??= { resolved: 0, correct: 0, pnlMicro: 0 });
    if (m.resolved) {
      cat.resolved++;
      if (m.correct) cat.correct++;
    }
  }
  for (const pos of ledger.positions) {
    const cat = (byCategory[pos.category] ??= { resolved: 0, correct: 0, pnlMicro: 0 });
    cat.pnlMicro += pos.realizedPnlMicro;
  }

  const w7 = emptyWindow();
  const w30 = emptyWindow();
  const w90 = emptyWindow();
  const dayMs = 86_400_000;
  const windows = [
    [w7, 7],
    [w30, 30],
    [w90, 90],
  ] as const;
  const inWindow = (days: number, at: string) =>
    now.getTime() - new Date(at).getTime() <= days * dayMs;
  // Trade counts stay per-trade; resolved/correct are deduped per market
  // (attributed to the market's first buy) and P&L follows the ledger's
  // realised events (sells at the sell date, resolutions at the last trade).
  for (const t of trades) {
    for (const [w, days] of windows) if (inWindow(days, t.createdAt)) w.trades++;
  }
  for (const m of byMarket.values()) {
    if (!m.resolved) continue;
    for (const [w, days] of windows) {
      if (inWindow(days, m.firstTradeAt)) {
        w.resolved++;
        if (m.correct) w.correct++;
      }
    }
  }
  for (const e of ledger.realizedEvents) {
    for (const [w, days] of windows) {
      if (inWindow(days, e.createdAt)) w.pnlMicro += e.pnlMicro;
    }
  }

  // Equity curve for max drawdown: cumulative realised P&L in event order.
  let peak = 0;
  let equity = 0;
  let worstDrawdown = 0;
  for (const e of ledger.realizedEvents) {
    equity += e.pnlMicro;
    peak = Math.max(peak, equity);
    worstDrawdown = Math.min(worstDrawdown, equity - peak);
  }
  const buyCount = trades.filter((t) => (t.direction ?? "buy") === "buy").length;
  const maxDrawdownBps =
    buyCount > 0 && totalStakedMicro > 0
      ? Math.round((-worstDrawdown / totalStakedMicro) * 10_000)
      : null;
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
    avgPositionMicro: buyCount > 0 ? Math.round(totalStakedMicro / buyCount) : 0,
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
