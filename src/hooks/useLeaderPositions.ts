/**
 * useLeaderPositions — a trader's currently-held positions for the profile
 * page, each with the market's open/closed state and the leader's original
 * buy trade (the leaderTradeId a "Copy this position" action posts).
 *
 * Read path: the anon Supabase client, exactly like the Portfolio page —
 * the positions and trades tables both have public-read RLS policies
 * ("positions read" / "trades read": select using (true)), so no new API
 * endpoint is needed for this public profile data. Only public fields are
 * selected; no internal ids leak beyond the trade id the copy endpoint
 * itself requires.
 *
 * Market state comes from useMarkets (the live on-chain list): a position
 * is open only while its market is "active" there. A market missing from
 * the live list (old layout, never indexed) is treated as closed — never
 * with a working copy action. Zero-balance rows are omitted: nothing is
 * held, so there is no position to copy or show.
 */
"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { getSupabase } from "@/lib/supabase/client";
import { supabaseConfigured } from "@/lib/config";
import { useMarkets, type MarketsState } from "@/hooks/useMarkets";
import type { MarketStatus } from "@/lib/predict/markets";

/** One row of the positions table, as the Portfolio page maps it. */
export interface LeaderPositionRow {
  marketId: number;
  side: "yes" | "no";
  yesBalanceMicro: number;
  noBalanceMicro: number;
  costBasisMicro: number;
  avgEntryPriceBps: number | null;
  claimed: boolean;
}

/** One row of the trades table, as needed to resolve the original buy. */
export interface LeaderTradeRow {
  id: string;
  marketId: number;
  side: "yes" | "no";
  isCopy: boolean;
  createdAt: string;
}

/** A position as the profile page renders it. */
export interface LeaderPosition {
  marketId: number;
  marketName: string;
  side: "yes" | "no";
  /** Outcome tokens held, in micro-units (the side's balance). */
  sizeMicro: number;
  costBasisMicro: number;
  avgEntryPriceBps: number | null;
  isOpen: boolean;
  /** "Open" / "Resolved" / "Expired" / "Closed". */
  statusLabel: string;
  /**
   * Id of the leader's earliest recorded non-copy buy for this market +
   * side — the leaderTradeId POST /api/copy/opportunities expects. Null
   * when no such buy exists: the row then has no copy action.
   */
  leaderTradeId: string | null;
}

/** The outcome-token balance held for a position's side. */
export function positionSizeMicro(row: LeaderPositionRow): number {
  return row.side === "yes" ? row.yesBalanceMicro : row.noBalanceMicro;
}

export function positionStatusLabel(status: MarketStatus | null): string {
  if (status === "active") return "Open";
  if (status === "resolved") return "Resolved";
  if (status === "expired") return "Expired";
  return "Closed";
}

/**
 * Resolve a position to the leader's ORIGINAL BUY trade: the earliest
 * recorded trade by this leader for the same market + side that is not
 * itself a copy (is_copy = false). A position derives from one or more
 * buys; the earliest is the one the copy endpoint replays the size from.
 * Returns null when no such buy trade exists — the caller must then hide
 * the copy action for that row, never guess a trade id.
 */
export function findOriginalBuyTradeId(
  trades: LeaderTradeRow[],
  marketId: number,
  side: "yes" | "no",
): string | null {
  const buys = trades
    .filter((t) => !t.isCopy && t.marketId === marketId && t.side === side)
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
  return buys.length > 0 ? buys[0].id : null;
}

/**
 * The copy gate for one position row. The button is shown only when every
 * condition holds; otherwise the row shows nothing (no dead-end button).
 * Kept pure so the matrix is unit-tested, not eyeballed in the page.
 */
export function canCopyPosition(args: {
  authenticated: boolean;
  following: boolean;
  ownProfile: boolean;
  isOpen: boolean;
  leaderTradeId: string | null;
}): boolean {
  return (
    args.authenticated &&
    args.following &&
    !args.ownProfile &&
    args.isOpen &&
    args.leaderTradeId !== null
  );
}

/** Enrich raw position rows with market state + the original buy trade. */
export function buildLeaderPositions(
  rows: LeaderPositionRow[],
  trades: LeaderTradeRow[],
  marketFor: (marketId: number) => { name: string; status: MarketStatus } | null,
): LeaderPosition[] {
  return rows
    .filter((row) => positionSizeMicro(row) > 0)
    .map((row) => {
      const market = marketFor(row.marketId);
      const isOpen = market?.status === "active";
      return {
        marketId: row.marketId,
        marketName: market?.name ?? `Market #${row.marketId}`,
        side: row.side,
        sizeMicro: positionSizeMicro(row),
        costBasisMicro: row.costBasisMicro,
        avgEntryPriceBps: row.avgEntryPriceBps,
        isOpen,
        statusLabel: positionStatusLabel(market?.status ?? null),
        leaderTradeId: findOriginalBuyTradeId(trades, row.marketId, row.side),
      };
    })
    .sort((a, b) => (a.isOpen === b.isOpen ? 0 : a.isOpen ? -1 : 1));
}

export interface LeaderPositionsState {
  positions: LeaderPosition[];
  loading: boolean;
  error: string | null;
  /** Live markets (pass-through from useMarkets) for the CopyModal. */
  markets: MarketsState["markets"];
  refresh: () => Promise<void>;
}

export function useLeaderPositions(address: string): LeaderPositionsState {
  const { markets } = useMarkets();
  const [rows, setRows] = useState<LeaderPositionRow[]>([]);
  const [trades, setTrades] = useState<LeaderTradeRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Raw rows are fetched once per address; market state is re-derived
  // from the live list below, so a market poll never re-fetches Supabase.
  const refresh = useCallback(async () => {
    if (!supabaseConfigured()) {
      setRows([]);
      setTrades([]);
      return;
    }
    const sb = getSupabase();
    if (!sb) return;
    setLoading(true);
    try {
      const [{ data: pos, error: posError }, { data: tr, error: trError }] =
        await Promise.all([
          sb
            .from("positions")
            .select("*")
            .eq("wallet_address", address)
            .order("updated_at", { ascending: false }),
          sb
            .from("trades")
            .select("id, market_id, side, is_copy, created_at")
            .eq("wallet_address", address)
            .eq("status", "confirmed")
            .order("created_at", { ascending: true })
            .limit(200),
        ]);
      if (posError) throw new Error(posError.message);
      if (trError) throw new Error(trError.message);
      setRows(
        (pos ?? []).map((p) => ({
          marketId: Number(p.market_id),
          side: p.side as "yes" | "no",
          yesBalanceMicro: Number(p.yes_balance_micro ?? 0),
          noBalanceMicro: Number(p.no_balance_micro ?? 0),
          costBasisMicro: Number(p.cost_basis_micro ?? 0),
          avgEntryPriceBps:
            p.avg_entry_price_bps === null || p.avg_entry_price_bps === undefined
              ? null
              : Number(p.avg_entry_price_bps),
          claimed: Boolean(p.claimed),
        })),
      );
      setTrades(
        (tr ?? []).map((t) => ({
          id: String(t.id),
          marketId: Number(t.market_id),
          side: t.side as "yes" | "no",
          isCopy: Boolean(t.is_copy),
          createdAt: String(t.created_at),
        })),
      );
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [address]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Positions are re-derived whenever the live market list refreshes, so
  // a market that resolves flips to closed without a Supabase re-fetch.
  const positions = useMemo(() => {
    const marketFor = (marketId: number) => {
      const m = markets.find((mk) => mk.marketId === marketId);
      return m ? { name: m.name, status: m.status } : null;
    };
    return buildLeaderPositions(rows, trades, marketFor);
  }, [rows, trades, markets]);

  return { positions, loading, error, markets, refresh };
}
