/**
 * useFeed — Mirror Feed: trades executed through MirrorMarkets by wallets the
 * user follows (plus their own), newest first, with market, outcome, size,
 * signature and copy action. Only VERIFIED trades are ever recorded, so the
 * feed never shows an unconfirmed trade. Empty when Supabase is not configured.
 */
"use client";

import { useCallback, useEffect, useState } from "react";
import { getSupabase } from "@/lib/supabase/client";
import { supabaseConfigured } from "@/lib/config";

export interface FeedItem {
  id: string;
  signature: string;
  walletAddress: string;
  username: string | null;
  marketId: number;
  marketName: string;
  side: "yes" | "no";
  amountMicro: number;
  priceBps: number | null;
  isCopy: boolean;
  createdAt: string;
}

export function useFeed(followingIds: string[] | null, limit = 50) {
  const [items, setItems] = useState<FeedItem[]>([]);
  // Honest first paint: a fetch starts on mount, so loading starts true —
  // the feed must show a loading state, never the "no activity" empty state,
  // before the fetch has completed.
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!supabaseConfigured()) {
      setItems([]);
      // No fetch runs in chain-only mode: clear the initial loading state
      // so the feed can honestly show its empty state.
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const sb = getSupabase();
      if (!sb) return;
      let query = sb
        .from("trades")
        .select(
          "id, signature, wallet_address, market_id, side, amount_micro, price_bps, is_copy, created_at, markets(name), profiles(username)",
        )
        .eq("status", "confirmed")
        .order("created_at", { ascending: false })
        .limit(limit);
      if (followingIds && followingIds.length > 0) {
        query = query.in("wallet_id", followingIds);
      }
      const { data, error: e } = await query;
      if (e) throw new Error(e.message);
      setItems(
        (data ?? []).map((row: Record<string, unknown>) => ({
          id: row.id as string,
          signature: row.signature as string,
          walletAddress: row.wallet_address as string,
          username: (row.profiles as { username?: string | null } | null)?.username ?? null,
          marketId: row.market_id as number,
          marketName: (row.markets as { name?: string } | null)?.name ?? `Market #${row.market_id}`,
          side: row.side as "yes" | "no",
          amountMicro: row.amount_micro as number,
          priceBps: (row.price_bps as number | null) ?? null,
          isCopy: row.is_copy as boolean,
          createdAt: row.created_at as string,
        })),
      );
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [followingIds ? followingIds.join(",") : null, limit]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { items, loading, error, refresh };
}
