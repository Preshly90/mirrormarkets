/**
 * GET /api/copy/opportunities — pending copy events for the SESSION
 * wallet, joined with the leader trade and the market. Session required;
 * the follower is always the session wallet — a caller can read only
 * their own authorized activity, never another wallet's. A ?follower=
 * param naming a different wallet is a cross-wallet read and is rejected
 * with 403. The response is shaped to what the UI renders: the event
 * carries no follower signature, idempotency key or failure detail, and
 * the trade/market/leader joins carry no internal ids or extra columns.
 */
import type { NextRequest } from "next/server";
import { walletUuid } from "@/lib/supabase/server";
import { err, json, requireSession, serviceOr503, validWallet } from "@/lib/api/http";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const [session, unauthorized] = requireSession(req);
  if (!session) return unauthorized;
  const [sb, notConfigured] = serviceOr503();
  if (!sb) return notConfigured;
  // Identity comes from the session, never from the query string. A
  // ?follower= that names another wallet is a cross-wallet read (403).
  const followerParam = validWallet(req.nextUrl.searchParams.get("follower"));
  if (followerParam && followerParam !== session.walletAddress) {
    return err("You can only read your own copy opportunities.", 403);
  }
  const follower = session.walletAddress;
  const statusParam = req.nextUrl.searchParams.get("status") ?? "pending";
  const allowed = ["pending", "approved", "executed", "failed", "expired", "rejected"] as const;
  type CopyStatus = (typeof allowed)[number];
  if (!(allowed as readonly string[]).includes(statusParam)) {
    return err(`status must be one of ${allowed.join(", ")}.`, 400);
  }
  const status = statusParam as CopyStatus;

  // Explicit column lists: the joins return only what the UI renders —
  // no signatures, wallet ids, or internal row ids leak through.
  const { data: events, error } = await sb
    .from("copy_events")
    // leader_id is selected only for the leader join below — it is NOT
    // exposed in the shaped event returned to the caller.
    .select("id, leader_trade_id, leader_id, market_id, proposed_amount_micro, status, created_at")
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
      ? sb.from("trades").select("id, side, amount_micro, wallet_address").in("id", tradeIds)
      : Promise.resolve({ data: [] as never[] }),
    marketIds.length
      ? sb.from("markets").select("market_id, name").in("market_id", marketIds)
      : Promise.resolve({ data: [] as never[] }),
    leaderIds.length
      ? sb.from("profiles").select("id, wallet_address, username, display_name").in("id", leaderIds)
      : Promise.resolve({ data: [] as never[] }),
  ]);
  const tradesById = new Map((tradesRes.data ?? []).map((t) => [t.id, t]));
  const marketsById = new Map((marketsRes.data ?? []).map((m) => [m.market_id, m]));
  const leadersById = new Map((leadersRes.data ?? []).map((p) => [p.id, p]));

  return json({
    opportunities: (events ?? []).map((e) => {
      const trade = tradesById.get(e.leader_trade_id);
      const market = marketsById.get(e.market_id);
      const leader = leadersById.get(e.leader_id);
      return {
        // The event is shaped, not the raw row: no follower signature,
        // idempotency key, executed amount or failure detail.
        event: {
          id: e.id,
          leader_trade_id: e.leader_trade_id,
          market_id: e.market_id,
          proposed_amount_micro: e.proposed_amount_micro,
          status: e.status,
          created_at: e.created_at,
        },
        leaderTrade: trade
          ? {
              side: trade.side,
              amount_micro: trade.amount_micro,
              wallet_address: trade.wallet_address,
            }
          : null,
        market: market ? { name: market.name } : null,
        leader: leader
          ? { username: leader.username, display_name: leader.display_name }
          : null,
      };
    }),
  });
}
