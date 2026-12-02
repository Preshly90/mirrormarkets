/**
 * POST /api/markets/sync — index on-chain markets into public.markets.
 * Dev-only sync endpoint: it only READS chain state and upserts market rows
 * (no user funds, no signing, no session). It is intentionally open so a
 * cron or the demo script can keep the index fresh; it never writes trades,
 * profiles, or copy state. Rate-limited by design: one batched
 * fetchAllMarkets call per invocation.
 */
import { getConnection } from "@/lib/solana/connection";
import { getReadOnlyClient } from "@/lib/predict/client";
import { listMarkets } from "@/lib/predict/markets";
import { err, json, serviceOr503 } from "@/lib/api/http";

export const dynamic = "force-dynamic";

export async function POST() {
  const [sb, notConfigured] = serviceOr503();
  if (!sb) return notConfigured;
  let views;
  try {
    views = await listMarkets(getReadOnlyClient(getConnection()));
  } catch (e) {
    return err(`Could not list on-chain markets: ${(e as Error).message}`, 502);
  }
  const rows = views.map((v) => ({
    market_id: v.marketId,
    market_pda: v.pda.toBase58(),
    name: v.name,
    authority: v.authority,
    category: v.category,
    end_ts: new Date(v.endTs * 1000).toISOString(),
    resolved: v.status === "resolved",
    winning_side: v.account.winningSide,
  }));
  const { error } = await sb.from("markets").upsert(rows, { onConflict: "market_id" });
  if (error) return err(`Could not upsert markets: ${error.message}`, 500);
  return json({
    synced: rows.length,
    active: rows.filter((r) => !r.resolved && new Date(r.end_ts).getTime() > Date.now()).length,
    marketIds: rows.map((r) => r.market_id),
  });
}
