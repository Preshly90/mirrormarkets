/**
 * useCopyOpportunities — pending copy events for the current wallet, each with
 * its proposed amount and a fresh-quote affordance. The quote is fetched at
 * review time (never reused from the leader's quote) — see TradeTicket/CopyModal.
 *
 * Read path: GET /api/copy/opportunities (service-role route, SIWS
 * session required — the follower is the session wallet, so the hook
 * sends the stored session JWT). The hook used to query copy_events
 * directly with the anon Supabase client, but the RLS policy on
 * copy_events ("copy_events read": auth.uid() = follower_id) can never
 * match a wallet user — wallet UUIDs have no auth.users row and the
 * anon client carries no Supabase Auth session, so auth.uid() is NULL and the
 * query always returned []. The API route reads with the service-role client
 * and returns the same events; that is the read path now.
 */
"use client";

import { useCallback, useEffect, useState } from "react";
import { supabaseConfigured } from "@/lib/config";
import { getSiwsToken } from "@/hooks/useAuth";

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

/** Shape of one entry of GET /api/copy/opportunities. */
export interface ApiOpportunity {
  event: {
    id: string;
    leader_trade_id: string;
    market_id: number;
    proposed_amount_micro: number;
    status: string;
    created_at: string;
  };
  leaderTrade: {
    side: string;
    amount_micro: number;
    wallet_address: string;
  } | null;
  market: { name?: string | null } | null;
  leader: { username?: string | null; display_name?: string | null } | null;
}

export function opportunitiesUrl(followerAddress: string, status = "pending"): string {
  return `/api/copy/opportunities?follower=${encodeURIComponent(followerAddress)}&status=${encodeURIComponent(status)}`;
}

/** Map one API entry to the CopyOpportunity the UI renders. Pure — unit-tested. */
export function mapApiOpportunity(raw: ApiOpportunity): CopyOpportunity {
  const trade = raw.leaderTrade;
  return {
    id: raw.event.id,
    leaderTradeId: raw.event.leader_trade_id,
    leaderWallet: trade?.wallet_address ?? "",
    leaderUsername: raw.leader?.username ?? raw.leader?.display_name ?? null,
    marketId: raw.event.market_id,
    marketName: raw.market?.name ?? `Market #${raw.event.market_id}`,
    side: (trade?.side as "yes" | "no") ?? "yes",
    leaderAmountMicro: trade?.amount_micro ?? 0,
    proposedAmountMicro: raw.event.proposed_amount_micro,
    status: raw.event.status,
    createdAt: raw.event.created_at,
  };
}

export function useCopyOpportunities(followerAddress: string | null) {
  const [opportunities, setOpportunities] = useState<CopyOpportunity[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!supabaseConfigured() || !followerAddress) {
      setOpportunities([]);
      return;
    }
    // Opportunities are private to the follower: the route requires a
    // SIWS session and reads only the session wallet's events. Without a
    // session there is nothing to show (and no request to make).
    const token = getSiwsToken(followerAddress);
    if (!token) {
      setOpportunities([]);
      return;
    }
    setLoading(true);
    try {
      const res = await fetch(opportunitiesUrl(followerAddress), {
        headers: { authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error(`Opportunities request failed: ${res.status}`);
      const body = (await res.json()) as { opportunities?: ApiOpportunity[] };
      setOpportunities((body.opportunities ?? []).map(mapApiOpportunity));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [followerAddress]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { opportunities, loading, error, refresh };
}
