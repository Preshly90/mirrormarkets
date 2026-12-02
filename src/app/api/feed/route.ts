/**
 * GET /api/feed?following=<walletA,walletB,...>&limit= — recent confirmed
 * trades (with market + profile) for the wallets being followed. With no
 * ?following=, returns the most recent confirmed trades overall.
 */
import type { NextRequest } from "next/server";
import { err, json, serviceOr503, validWallet } from "@/lib/api/http";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const [sb, notConfigured] = serviceOr503();
  if (!sb) return notConfigured;
  const limitRaw = Number(req.nextUrl.searchParams.get("limit") ?? 50);
  const limit = Number.isInteger(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 100) : 50;
  const followingParam = req.nextUrl.searchParams.get("following") ?? "";
  const following = followingParam
    .split(",")
    .map((w) => validWallet(w.trim()))
    .filter((w): w is string => w !== null);

  let query = sb
    .from("trades")
    .select("*")
    .eq("status", "confirmed")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (following.length > 0) query = query.in("wallet_address", following);
  const { data: trades, error } = await query;
  if (error) return err(`Could not read feed: ${error.message}`, 500);

  const marketIds = [...new Set((trades ?? []).map((t) => t.market_id))];
  const wallets = [...new Set((trades ?? []).map((t) => t.wallet_address))];
  const [marketsRes, profilesRes] = await Promise.all([
    marketIds.length
      ? sb.from("markets").select("*").in("market_id", marketIds)
      : Promise.resolve({ data: [] as never[] }),
    wallets.length
      ? sb.from("profiles").select("wallet_address, username, display_name, avatar_url").in("wallet_address", wallets)
      : Promise.resolve({ data: [] as never[] }),
  ]);
  const marketsById = new Map((marketsRes.data ?? []).map((m) => [m.market_id, m]));
  const profilesByWallet = new Map(
    (profilesRes.data ?? []).map((p) => [p.wallet_address, p]),
  );
  return json({
    items: (trades ?? []).map((t) => ({
      trade: t,
      market: marketsById.get(t.market_id) ?? null,
      profile: profilesByWallet.get(t.wallet_address) ?? null,
    })),
  });
}
