/**
 * POST /api/stats/recompute {walletAddress} — recompute user_stats from the
 * wallet's VERIFIED trades plus on-chain market resolution, and recompute
 * positions from those trades. The chain is the source of truth: accuracy
 * counts only resolved markets (see computeTraderMetrics).
 *
 * Realized P&L per trade: sells return their expected USDC out; a buy on a
 * market that resolved in the trader's favour is worth its expected token
 * out × 1 mUSDC (claim value); buys on unresolved or lost markets return 0
 * until they are sold or claimed.
 */
import type { NextRequest } from "next/server";
import { PublicKey } from "@solana/web3.js";
import { getConnection } from "@/lib/solana/connection";
import { getReadOnlyClient } from "@/lib/predict/client";
import { fetchMarkets } from "@/lib/predict/pm-amm-helpers";
import { categorizeMarket } from "@/lib/predict/markets";
import { computeTraderMetrics, type VerifiedTrade } from "@/lib/analytics/metrics";
import { walletUuid } from "@/lib/supabase/server";
import { err, json, readJson, serviceOr503, validWallet } from "@/lib/api/http";
import { ensureProfile } from "@/lib/api/profiles";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const [sb, notConfigured] = serviceOr503();
  if (!sb) return notConfigured;
  const body = await readJson(req);
  const walletAddress = validWallet(body.walletAddress);
  if (!walletAddress) return err("walletAddress must be a valid Solana address.", 400);

  await ensureProfile(sb, walletAddress);
  const walletId = walletUuid(walletAddress);

  const { data: trades, error: tradesError } = await sb
    .from("trades")
    .select("*")
    .eq("wallet_id", walletId)
    .order("created_at", { ascending: true });
  if (tradesError) return err(`Could not read trades: ${tradesError.message}`, 500);
  const tradeRows = trades ?? [];

  // Batch-fetch the on-chain accounts for every traded market (one RPC call).
  const marketIds = [...new Set(tradeRows.map((t) => t.market_id))];
  const connection = getConnection();
  const client = getReadOnlyClient(connection);
  const pdas: PublicKey[] = [];
  const pdaByMarket = new Map<number, PublicKey>();
  for (const id of marketIds) {
    try {
      const pda = client.marketPda(id);
      pdas.push(pda);
      pdaByMarket.set(id, pda);
    } catch {
      // Skip un-derivable ids; they resolve as unresolved below.
    }
  }
  const accounts = pdas.length ? await fetchMarkets(client, pdas).catch(() => []) : [];
  const accountByMarket = new Map<number, (typeof accounts)[number]>();
  marketIds.forEach((id, i) => {
    const pda = pdaByMarket.get(id);
    if (pda) accountByMarket.set(id, accounts[pdas.indexOf(pda)] ?? null);
  });

  const { data: marketRows } = await sb
    .from("markets")
    .select("market_id, name, category")
    .in("market_id", marketIds.length ? marketIds : [-1]);
  const categoryByMarket = new Map(
    (marketRows ?? []).map((m) => [m.market_id, m.category as string]),
  );

  const verified: VerifiedTrade[] = tradeRows.map((t) => {
    const account = accountByMarket.get(t.market_id);
    const winningSide = (account?.winningSide ?? 0) as 0 | 1 | 2;
    const resolved = Boolean(account?.resolved) && winningSide !== 0;
    const correct =
      resolved &&
      ((winningSide === 1 && t.side === "yes") || (winningSide === 2 && t.side === "no"));
    const isSell = t.direction === "yesToUsdc" || t.direction === "noToUsdc";
    const returnedMicro = isSell
      ? (t.expected_out_micro ?? 0)
      : correct
        ? (t.expected_out_micro ?? 0)
        : 0;
    return {
      marketId: t.market_id,
      side: t.side,
      amountMicro: t.amount_micro,
      priceBps: t.price_bps ?? 0,
      category: categoryByMarket.get(t.market_id) ?? categorizeMarket(""),
      winningSide: resolved ? winningSide : null,
      returnedMicro,
      createdAt: t.created_at,
    };
  });

  const metrics = computeTraderMetrics(verified);

  const { error: statsError } = await sb.from("user_stats").upsert(
    {
      wallet_id: walletId,
      wallet_address: walletAddress,
      resolved_count: metrics.resolvedCount,
      correct_count: metrics.correctCount,
      accuracy_bps: metrics.accuracyBps,
      realized_pnl_micro: metrics.realizedPnlMicro,
      total_staked_micro: metrics.totalStakedMicro,
      roi_bps: metrics.roiBps,
      avg_position_micro: metrics.avgPositionMicro,
      max_drawdown_bps: metrics.maxDrawdownBps,
      trades_count: metrics.tradesCount,
      by_category: metrics.byCategory,
      window_7d: metrics.window7d as unknown as Record<string, unknown>,
      window_30d: metrics.window30d as unknown as Record<string, unknown>,
      window_90d: metrics.window90d as unknown as Record<string, unknown>,
      sample_sufficient: metrics.sampleSufficient,
    },
    { onConflict: "wallet_id" },
  );
  if (statsError) return err(`Could not upsert user_stats: ${statsError.message}`, 500);

  // Positions from verified trades: buys add tokens at cost; sells remove
  // tokens and reduce cost basis pro-rata at the average entry price.
  type PositionAcc = {
    yesBalance: number;
    noBalance: number;
    costBasis: number;
    realizedPnl: number;
  };
  const accByKey = new Map<string, PositionAcc>();
  for (const t of tradeRows) {
    const key = `${t.market_id}:${t.side}`;
    const acc = accByKey.get(key) ?? { yesBalance: 0, noBalance: 0, costBasis: 0, realizedPnl: 0 };
    const balance = t.side === "yes" ? acc.yesBalance : acc.noBalance;
    if (t.direction === "usdcToYes" || t.direction === "usdcToNo") {
      const tokens = t.expected_out_micro ?? 0;
      if (t.side === "yes") acc.yesBalance += tokens;
      else acc.noBalance += tokens;
      acc.costBasis += t.amount_micro;
    } else if (t.direction === "yesToUsdc" || t.direction === "noToUsdc") {
      const sold = Math.min(t.amount_micro, balance);
      const costRemoved =
        balance > 0 ? Math.round((acc.costBasis * sold) / balance) : 0;
      if (t.side === "yes") acc.yesBalance -= sold;
      else acc.noBalance -= sold;
      acc.costBasis = Math.max(acc.costBasis - costRemoved, 0);
      acc.realizedPnl += (t.expected_out_micro ?? 0) - costRemoved;
    }
    accByKey.set(key, acc);
  }
  for (const [key, acc] of accByKey) {
    const [marketId, side] = key.split(":");
    const totalTokens = acc.yesBalance + acc.noBalance;
    await sb.from("positions").upsert(
      {
        wallet_id: walletId,
        wallet_address: walletAddress,
        market_id: Number(marketId),
        side: side as "yes" | "no",
        yes_balance_micro: acc.yesBalance,
        no_balance_micro: acc.noBalance,
        cost_basis_micro: acc.costBasis,
        avg_entry_price_bps:
          totalTokens > 0 && acc.costBasis > 0
            ? Math.round((acc.costBasis / totalTokens) * 10_000)
            : null,
        realized_pnl_micro: acc.realizedPnl,
      },
      { onConflict: "wallet_id,market_id,side" },
    );
  }

  return json({ walletAddress, stats: metrics, positionsRecomputed: accByKey.size });
}
