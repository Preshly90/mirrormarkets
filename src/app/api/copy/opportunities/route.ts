/**
 * GET /api/copy/opportunities?follower= — pending copy events for a
 * follower, joined with the leader trade and the market.
 */
import type { NextRequest } from "next/server";
import { walletUuid } from "@/lib/supabase/server";
import { err, json, serviceOr503, validWallet } from "@/lib/api/http";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const [sb, notConfigured] = serviceOr503();
  if (!sb) return notConfigured;
  const follower = validWallet(req.nextUrl.searchParams.get("follower"));
  if (!follower) return err("Query param ?follower=<solana address> is required.", 400);
  const statusParam = req.nextUrl.searchParams.get("status") ?? "pending";
  const allowed = ["pending", "approved", "executed", "failed", "expired", "rejected"] as const;
  type CopyStatus = (typeof allowed)[number];
  if (!(allowed as readonly string[]).includes(statusParam)) {
    return err(`status must be one of ${allowed.join(", ")}.`, 400);
  }
  const status = statusParam as CopyStatus;

  const { data: events, error } = await sb
    .from("copy_events")
    .select("*")
    .eq("follower_id", walletUuid(follower))
    .eq("status", status)
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) return err(`Could not read copy opportunities: ${error.message}`, 500);

  const tradeIds = [...new Set((events ?? []).map((e) => e.leader_trade_id))];
  const marketIds = [...new Set((events ?? []).map((e) => e.market_id))];
  const leaderIds = [...new Set((events ?? []).map((e) => e.leader_id))];
  const [tradesRes, marketsRes, leadersRes] = await Promise.all([
    tradeIds.length
      ? sb.from("trades").select("*").in("id", tradeIds)
      : Promise.resolve({ data: [] as never[] }),
    marketIds.length
      ? sb.from("markets").select("*").in("market_id", marketIds)
      : Promise.resolve({ data: [] as never[] }),
    leaderIds.length
      ? sb.from("profiles").select("id, wallet_address, username, display_name").in("id", leaderIds)
      : Promise.resolve({ data: [] as never[] }),
  ]);
  const tradesById = new Map((tradesRes.data ?? []).map((t) => [t.id, t]));
  const marketsById = new Map((marketsRes.data ?? []).map((m) => [m.market_id, m]));
  const leadersById = new Map((leadersRes.data ?? []).map((p) => [p.id, p]));

  return json({
    opportunities: (events ?? []).map((e) => ({
      event: e,
      leaderTrade: tradesById.get(e.leader_trade_id) ?? null,
      market: marketsById.get(e.market_id) ?? null,
      leader: leadersById.get(e.leader_id) ?? null,
    })),
  });
}
