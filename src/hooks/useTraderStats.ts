/**
 * useTraderStats — a trader's public profile + verified stats (user_stats).
 * Stats come only from verified trades; a missing row means "no verified
 * history yet", never zeros presented as a record.
 */
"use client";

import { useCallback, useEffect, useState } from "react";
import { getSupabase } from "@/lib/supabase/client";
import { supabaseConfigured } from "@/lib/config";

export interface TraderStats {
  walletAddress: string;
  username: string | null;
  displayName: string | null;
  bio: string | null;
  avatarUrl: string | null;
  followers: number;
  following: number;
  resolvedCount: number;
  correctCount: number;
  accuracyBps: number | null;
  realizedPnlMicro: number;
  roiBps: number | null;
  tradesCount: number;
  sampleSufficient: boolean;
  hasHistory: boolean;
}

export function useTraderStats(walletAddress: string | null) {
  const [stats, setStats] = useState<TraderStats | null>(null);
  // Honest first paint: when an address is present a fetch starts on mount,
  // so loading starts true — the card must show a skeleton, never a
  // "no history" empty state, before the fetch has completed. With no
  // address there is nothing to fetch, so loading starts false.
  const [loading, setLoading] = useState(() => walletAddress !== null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!walletAddress) {
      setStats(null);
      setLoading(false);
      return;
    }
    if (!supabaseConfigured()) {
      setStats({
        walletAddress,
        username: null,
        displayName: null,
        bio: null,
        avatarUrl: null,
        followers: 0,
        following: 0,
        resolvedCount: 0,
        correctCount: 0,
        accuracyBps: null,
        realizedPnlMicro: 0,
        roiBps: null,
        tradesCount: 0,
        sampleSufficient: false,
        hasHistory: false,
      });
      // No fetch runs in chain-only mode: clear the initial loading state
      // so the card can honestly say there is no verified history yet.
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const sb = getSupabase();
      if (!sb) return;
      const [{ data: profile }, { data: userStats }, { count: followersCount }] = await Promise.all([
        sb.from("profiles").select("*").eq("wallet_address", walletAddress).maybeSingle(),
        sb.from("user_stats").select("*").eq("wallet_address", walletAddress).maybeSingle(),
        sb.from("follows").select("id", { count: "exact", head: true }).eq("following_wallet", walletAddress),
      ]);
      const followingCount = await sb
        .from("follows")
        .select("id", { count: "exact", head: true })
        .eq("follower_wallet", walletAddress);
      setStats({
        walletAddress,
        username: profile?.username ?? null,
        displayName: profile?.display_name ?? null,
        bio: profile?.bio ?? null,
        avatarUrl: profile?.avatar_url ?? null,
        followers: followersCount ?? 0,
        following: followingCount.count ?? 0,
        resolvedCount: userStats?.resolved_count ?? 0,
        correctCount: userStats?.correct_count ?? 0,
        accuracyBps: userStats?.accuracy_bps ?? null,
        realizedPnlMicro: userStats?.realized_pnl_micro ?? 0,
        roiBps: userStats?.roi_bps ?? null,
        tradesCount: userStats?.trades_count ?? 0,
        sampleSufficient: userStats?.sample_sufficient ?? false,
        hasHistory: Boolean(userStats && userStats.trades_count > 0),
      });
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [walletAddress]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { stats, loading, error, refresh };
}
