/**
 * useCopyOpportunities — pending copy events for the current wallet, each with
 * its proposed amount and a fresh-quote affordance. The quote is fetched at
 * review time (never reused from the leader's quote) — see TradeTicket/CopyModal.
 */
"use client";

import { useCallback, useEffect, useState } from "react";
import { getSupabase } from "@/lib/supabase/client";
import { supabaseConfigured } from "@/lib/config";

export interface CopyOpportunity {
  id: string;
  leaderTradeId: string;
  leaderWallet: string;
  leaderUsername: string | null;
  marketId: number;
  marketName: string;
  side: "yes" | "no";
  leaderAmountMicro: number;
  proposedAmountMicro: number;
  status: string;
  createdAt: string;
}

export function useCopyOpportunities(followerId: string | null) {
  const [opportunities, setOpportunities] = useState<CopyOpportunity[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!supabaseConfigured() || !followerId) {
      setOpportunities([]);
      return;
    }
    setLoading(true);
    try {
      const sb = getSupabase();
      if (!sb) return;
      const { data, error: e } = await sb
        .from("copy_events")
        .select(
          "id, leader_trade_id, leader_id, market_id, proposed_amount_micro, status, created_at, trades!copy_events_leader_trade_id_fkey(side, amount_micro, wallet_address), markets(name)",
        )
        .eq("follower_id", followerId)
        .eq("status", "pending")
        .order("created_at", { ascending: false });
      if (e) throw new Error(e.message);
      setOpportunities(
        (data ?? []).map((row: Record<string, unknown>) => {
          const trade = row.trades as { side?: string; amount_micro?: number; wallet_address?: string } | null;
          return {
            id: row.id as string,
            leaderTradeId: row.leader_trade_id as string,
            leaderWallet: trade?.wallet_address ?? "",
            leaderUsername: null,
            marketId: row.market_id as number,
            marketName: (row.markets as { name?: string } | null)?.name ?? `Market #${row.market_id}`,
            side: (trade?.side as "yes" | "no") ?? "yes",
            leaderAmountMicro: trade?.amount_micro ?? 0,
            proposedAmountMicro: row.proposed_amount_micro as number,
            status: row.status as string,
            createdAt: row.created_at as string,
          };
        }),
      );
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [followerId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { opportunities, loading, error, refresh };
}
