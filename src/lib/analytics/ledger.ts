/**
 * Chronological position ledger (Finding 6 fix). Pure functions over
 * VERIFIED trades. Never fabricate: every input is a trade the server
 * verified on-chain.
 *
 * Units are kept strictly separate — this is the whole point of the ledger:
 * - a BUY deploys mUSDC (`amountMicro`) and receives outcome tokens
 *   (`outMicro`). Only buys add to the ROI denominator.
 * - a SELL removes outcome tokens (`amountMicro`) and returns mUSDC
 *   (`outMicro`). Its realised P&L is proceeds minus the PRO-RATA USDC
 *   cost basis of the tokens sold — never proceeds minus token units.
 * - at RESOLUTION, winning tokens are worth 1 mUSDC each and losing tokens
 *   are worth 0; the remaining cost basis is realised then. Claim status is
 *   tracked separately (see src/lib/claims.ts) and does not change the P&L:
 *   a resolved position's value is realised whether or not the claim
 *   transaction has been indexed yet.
 *
 * Positions are keyed by wallet + market + side. Accuracy is computed at
 * the market/prediction level from these positions (see
 * computeTraderMetrics), so multiple fills on one market count as ONE
 * resolved prediction.
 */
export type LedgerSide = "yes" | "no";
export type LedgerDirection = "buy" | "sell";

export interface LedgerTrade {
  /** Wallet the trade belongs to. Omit for single-wallet inputs. */
  wallet?: string;
  marketId: number;
  side: LedgerSide;
  direction: LedgerDirection;
  /**
   * Buy: mUSDC paid in. Sell: outcome tokens sold. Raw micro-units.
   * The two meanings must never be summed together as if both were USDC.
   */
  amountMicro: number;
  /**
   * Buy: outcome tokens received. Sell: mUSDC proceeds. Raw micro-units.
   */
  outMicro: number;
  /** 0 = unresolved, 1 = YES won, 2 = NO won, null = unknown (unresolved). */
  winningSide: 0 | 1 | 2 | null;
  category: string;
  createdAt: string; // ISO
}

export interface LedgerPosition {
  /** `${wallet}:${marketId}:${side}` */
  key: string;
  wallet: string;
  marketId: number;
  side: LedgerSide;
  category: string;
  /** Outcome tokens still held (0 after resolution settles the position). */
  tokensMicro: number;
  /** USDC cost of the tokens still held (0 after resolution). */
  costBasisMicro: number;
  /** Total USDC ever deployed into this position (buys only). */
  deployedMicro: number;
  /** P&L realised from sells (before resolution). */
  sellPnlMicro: number;
  /** P&L realised at resolution (0 while the market is unresolved). */
  resolutionPnlMicro: number;
  /** Total realised P&L = sells + resolution. */
  realizedPnlMicro: number;
  resolved: boolean;
  /** Resolved and this side is the winning side. */
  won: boolean;
  firstTradeAt: string;
  lastTradeAt: string;
}

export interface RealizedEvent {
  pnlMicro: number;
  /** Sell: the sell's timestamp. Resolution: the position's last trade —
   * the true resolution timestamp is not in the trade data, so the last
   * trade is the closest honest date (never earlier than the prediction). */
  createdAt: string;
  category: string;
  marketId: number;
  kind: "sell" | "resolution";
}

export interface LedgerSummary {
  positions: LedgerPosition[];
  /** Total USDC capital deployed (buys only) — the ROI denominator. */
  totalDeployedMicro: number;
  /** Total realised P&L: sells + resolutions. */
  realizedPnlMicro: number;
  /** Chronological realised P&L events (equity curve / window attribution). */
  realizedEvents: RealizedEvent[];
  /** Distinct markets the wallet bought into (predictions made). */
  marketsTraded: number;
}

interface WorkingPosition extends LedgerPosition {
  winningSide: 0 | 1 | 2 | null;
}

export function buildLedger(trades: LedgerTrade[]): LedgerSummary {
  const sorted = [...trades].sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
  );
  const byKey = new Map<string, WorkingPosition>();
  const marketResolution = new Map<number, 0 | 1 | 2>();
  const realizedEvents: RealizedEvent[] = [];

  for (const t of sorted) {
    const key = `${t.wallet ?? ""}:${t.marketId}:${t.side}`;
    let pos = byKey.get(key);
    if (!pos) {
      pos = {
        key,
        wallet: t.wallet ?? "",
        marketId: t.marketId,
        side: t.side,
        category: t.category,
        tokensMicro: 0,
        costBasisMicro: 0,
        deployedMicro: 0,
        sellPnlMicro: 0,
        resolutionPnlMicro: 0,
        realizedPnlMicro: 0,
        resolved: false,
        won: false,
        firstTradeAt: t.createdAt,
        lastTradeAt: t.createdAt,
        winningSide: null,
      };
      byKey.set(key, pos);
    }
    pos.lastTradeAt = t.createdAt;

    // One market resolves once; keep the first resolved value seen.
    if (t.winningSide !== null && t.winningSide !== 0) {
      if (!marketResolution.has(t.marketId)) marketResolution.set(t.marketId, t.winningSide);
      if (pos.winningSide === null) pos.winningSide = t.winningSide;
    }

    if (t.direction === "buy") {
      pos.tokensMicro += t.outMicro;
      pos.costBasisMicro += t.amountMicro;
      pos.deployedMicro += t.amountMicro;
    } else {
      // Sell: pro-rata cost basis of the tokens sold. A sell with no
      // recorded buys has no cost basis to remove (costRemoved 0), so the
      // full proceeds are booked — same convention as the position rebuild
      // in /api/stats/recompute; it only happens on a data gap.
      const sold = Math.min(t.amountMicro, pos.tokensMicro);
      const costRemoved =
        pos.tokensMicro > 0 ? Math.round((pos.costBasisMicro * sold) / pos.tokensMicro) : 0;
      pos.tokensMicro -= sold;
      pos.costBasisMicro = Math.max(pos.costBasisMicro - costRemoved, 0);
      const pnl = t.outMicro - costRemoved;
      pos.sellPnlMicro += pnl;
      realizedEvents.push({
        pnlMicro: pnl,
        createdAt: t.createdAt,
        category: t.category,
        marketId: t.marketId,
        kind: "sell",
      });
    }
  }

  let totalDeployedMicro = 0;
  let realizedPnlMicro = 0;
  const positions: LedgerPosition[] = [];
  for (const pos of byKey.values()) {
    const ws = marketResolution.get(pos.marketId);
    if (ws !== undefined) {
      pos.resolved = true;
      pos.won = (ws === 1 && pos.side === "yes") || (ws === 2 && pos.side === "no");
      // Winning tokens: 1 mUSDC each. Losing tokens: 0. The remaining
      // cost basis is realised here, win or lose.
      const valueMicro = pos.won ? pos.tokensMicro : 0;
      pos.resolutionPnlMicro = valueMicro - pos.costBasisMicro;
      realizedEvents.push({
        pnlMicro: pos.resolutionPnlMicro,
        createdAt: pos.lastTradeAt,
        category: pos.category,
        marketId: pos.marketId,
        kind: "resolution",
      });
      pos.tokensMicro = 0;
      pos.costBasisMicro = 0;
    }
    pos.realizedPnlMicro = pos.sellPnlMicro + pos.resolutionPnlMicro;
    totalDeployedMicro += pos.deployedMicro;
    realizedPnlMicro += pos.realizedPnlMicro;
    const { winningSide: _winningSide, ...publicPos } = pos;
    positions.push(publicPos);
  }

  // Chronological for the equity curve; Array.sort is stable, so a sell and
  // a resolution stamped at the same time keep replay order (sell first).
  realizedEvents.sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
  );

  const marketsTraded = new Set(
    positions.filter((p) => p.deployedMicro > 0).map((p) => p.marketId),
  ).size;

  return { positions, totalDeployedMicro, realizedPnlMicro, realizedEvents, marketsTraded };
}
