/**
 * POST /api/trades/record — record a trade ONLY after the server verifies
 * its signature on-chain (confirmed, no error, invokes the pm-AMM program,
 * signed by the claimed wallet). On success: inserts the trade (unique
 * signature — a duplicate returns the existing row), upserts the market row
 * if missing, updates the position, and creates pending copy_events for
 * every follower with an enabled copy setting for this leader.
 * On verification failure: 400 with the reason, nothing recorded.
 * SIWS session required (Finding 3): the wallet must be the session wallet.
 * Copy events are created ONLY for leader buys (Finding 4) — sells cannot
 * be copied by the buy-only CopyModal, so they must not create opportunities.
 */
import type { NextRequest } from "next/server";
import { PublicKey } from "@solana/web3.js";
import { getConnection } from "@/lib/solana/connection";
import { verifyTransaction } from "@/lib/predict/verify";
import { getReadOnlyClient } from "@/lib/predict/client";
import { categorizeMarket } from "@/lib/predict/markets";
import { calcCopyAmount, copyIdempotencyKey } from "@/lib/copy/engine";
import { walletUuid } from "@/lib/supabase/server";
import { err, json, readJson, requireSession, serviceOr503, validWallet } from "@/lib/api/http";
import { ensureProfile } from "@/lib/api/profiles";

export const dynamic = "force-dynamic";

const BUY_DIRECTIONS = ["usdcToYes", "usdcToNo"] as const;
const SELL_DIRECTIONS = ["yesToUsdc", "noToUsdc"] as const;

export async function POST(req: NextRequest) {
  const [session, unauthorized] = requireSession(req);
  if (!session) return unauthorized;
  const [sb, notConfigured] = serviceOr503();
  if (!sb) return notConfigured;
  const body = await readJson(req);

  const walletAddress = validWallet(body.walletAddress);
  if (!walletAddress) return err("walletAddress must be a valid Solana address.", 400);
  if (walletAddress !== session.walletAddress) {
    return err("The wallet must be the session wallet.", 403);
  }
  const signature = typeof body.signature === "string" ? body.signature : "";
  if (!signature) return err("signature is required.", 400);
  const marketId = Number(body.marketId);
  if (!Number.isInteger(marketId) || marketId < 0) {
    return err("marketId must be a non-negative integer.", 400);
  }
  const side = body.side === "yes" || body.side === "no" ? body.side : null;
  if (!side) return err("side must be 'yes' or 'no'.", 400);
  const direction = typeof body.direction === "string" ? body.direction : "";
  const knownDirections = [...BUY_DIRECTIONS, ...SELL_DIRECTIONS, "yesToNo", "noToYes"];
  if (!knownDirections.includes(direction)) {
    return err(`direction must be one of ${knownDirections.join(", ")}.`, 400);
  }
  const amountMicro = Number(body.amountMicro);
  if (!Number.isInteger(amountMicro) || amountMicro <= 0) {
    return err("amountMicro must be a positive integer (raw micro-units).", 400);
  }
  const expectedOutMicro =
    body.expectedOutMicro === undefined || body.expectedOutMicro === null
      ? null
      : Number(body.expectedOutMicro);
  const feeMicro =
    body.feeMicro === undefined || body.feeMicro === null ? null : Number(body.feeMicro);
  const priceBps =
    body.priceBps === undefined || body.priceBps === null ? null : Number(body.priceBps);
  const isCopy = body.isCopy === true;
  const leaderTradeId =
    typeof body.leaderTradeId === "string" && body.leaderTradeId ? body.leaderTradeId : null;

  // 1. Verify on-chain FIRST. Nothing is recorded on a failed verification.
  const verification = await verifyTransaction(getConnection(), signature, {
    expectedSigner: walletAddress,
    expected: {
      operation: "swap",
      marketId,
      side,
      direction,
      amountMicro,
    },
  });
  if (!verification.ok) {
    return err(`Transaction verification failed: ${verification.error}`, 400);
  }

  // 2. Idempotency: a signature already recorded returns the existing row.
  const { data: existingTrade } = await sb
    .from("trades")
    .select("*")
    .eq("signature", signature)
    .maybeSingle();
  if (existingTrade) return json({ trade: existingTrade, copyEventIds: [], created: false });

  await ensureProfile(sb, walletAddress);
  const walletId = walletUuid(walletAddress);

  // 3. Market row (FK target) — index it from the chain if missing.
  const { data: marketRow } = await sb
    .from("markets")
    .select("*")
    .eq("market_id", marketId)
    .maybeSingle();
  let marketCategory = marketRow?.category ?? "Crypto";
  if (!marketRow) {
    const client = getReadOnlyClient(getConnection());
    let marketPda: PublicKey;
    try {
      marketPda = client.marketPda(marketId);
    } catch {
      return err(`Could not derive a market PDA for marketId ${marketId}.`, 400);
    }
    const account = await client.fetchMarket(marketPda).catch(() => null);
    if (!account) {
      return err(`Market ${marketId} was not found on-chain; cannot record the trade.`, 400);
    }
    const name = new TextDecoder()
      .decode(new Uint8Array(account.name))
      .replace(/\0/g, "")
      .trim();
    marketCategory = categorizeMarket(name);
    const { error: marketError } = await sb.from("markets").upsert(
      {
        market_id: marketId,
        market_pda: marketPda.toBase58(),
        name,
        authority: account.authority.toBase58(),
        category: marketCategory,
        end_ts: new Date(account.endTs.toNumber() * 1000).toISOString(),
        resolved: account.resolved,
        winning_side: account.winningSide,
      },
      { onConflict: "market_id" },
    );
    if (marketError) return err(`Could not index market: ${marketError.message}`, 500);
  }

  // 4. Insert the verified trade.
  const { data: trade, error: tradeError } = await sb
    .from("trades")
    .insert({
      signature,
      wallet_id: walletId,
      wallet_address: walletAddress,
      market_id: marketId,
      side,
      direction,
      amount_micro: amountMicro,
      expected_out_micro: expectedOutMicro,
      fee_micro: feeMicro,
      price_bps: priceBps,
      status: "confirmed",
      slot: verification.slot ?? null,
      is_copy: isCopy,
      leader_trade_id: leaderTradeId,
    })
    .select()
    .single();
  if (tradeError) {
    if (tradeError.code === "23505") {
      const { data: raced } = await sb
        .from("trades")
        .select("*")
        .eq("signature", signature)
        .maybeSingle();
      if (raced) return json({ trade: raced, copyEventIds: [], created: false });
    }
    return err(`Could not record trade: ${tradeError.message}`, 500);
  }

  // 5. Position update (buys add tokens at cost; sells remove tokens).
  const isBuy = (BUY_DIRECTIONS as readonly string[]).includes(direction);
  const isSell = (SELL_DIRECTIONS as readonly string[]).includes(direction);
  if (isBuy || isSell) {
    const tokenDelta = isBuy ? (expectedOutMicro ?? 0) : amountMicro;
    const { data: pos } = await sb
      .from("positions")
      .select("*")
      .eq("wallet_id", walletId)
      .eq("market_id", marketId)
      .eq("side", side)
      .maybeSingle();
    if (isBuy) {
      const yesBalance = (pos?.yes_balance_micro ?? 0) + (side === "yes" ? tokenDelta : 0);
      const noBalance = (pos?.no_balance_micro ?? 0) + (side === "no" ? tokenDelta : 0);
      const costBasis = (pos?.cost_basis_micro ?? 0) + amountMicro;
      const totalTokens = yesBalance + noBalance;
      await sb.from("positions").upsert(
        {
          wallet_id: walletId,
          wallet_address: walletAddress,
          market_id: marketId,
          side,
          yes_balance_micro: yesBalance,
          no_balance_micro: noBalance,
          cost_basis_micro: costBasis,
          avg_entry_price_bps:
            totalTokens > 0 && priceBps !== null
              ? Math.round((costBasis / totalTokens) * 10_000)
              : (pos?.avg_entry_price_bps ?? null),
        },
        { onConflict: "wallet_id,market_id,side" },
      );
    } else if (pos) {
      // Sell: remove the sold tokens, reduce cost basis pro-rata.
      const balanceBefore = side === "yes" ? pos.yes_balance_micro : pos.no_balance_micro;
      const sold = Math.min(tokenDelta, balanceBefore);
      const remaining = balanceBefore - sold;
      const costRemoved =
        balanceBefore > 0 ? Math.round((pos.cost_basis_micro * sold) / balanceBefore) : 0;
      await sb
        .from("positions")
        .update({
          yes_balance_micro: side === "yes" ? remaining : pos.yes_balance_micro,
          no_balance_micro: side === "no" ? remaining : pos.no_balance_micro,
          cost_basis_micro: Math.max(pos.cost_basis_micro - costRemoved, 0),
          realized_pnl_micro:
            pos.realized_pnl_micro + (expectedOutMicro ?? 0) - costRemoved,
        })
        .eq("id", pos.id);
    }
  }

  // 6. Copy events: one pending event per follower with an enabled setting
  //    for this leader. Skip copy trades themselves (no copy-of-copy), and
  //    skip sells entirely (Finding 4): the copy UI only buys, so a leader
  //    sell must not create an opportunity the follower would execute as a
  //    buy. Sell / cross-side copying is unsupported until a follower-side
  //    execution flow, sizing model, and tests exist for it.
  const copyEventIds: string[] = [];
  if (!isCopy && isBuy) {
    const { data: settings } = await sb
      .from("copy_settings")
      .select("*")
      .eq("leader_id", walletId)
      .eq("enabled", true);
    for (const setting of settings ?? []) {
      if (!setting.categories.includes(marketCategory)) continue;
      await ensureProfile(sb, setting.follower_wallet);
      const { data: followerEvents } = await sb
        .from("copy_events")
        .select("proposed_amount_micro, executed_amount_micro, status")
        .eq("follower_id", setting.follower_id)
        .in("status", ["pending", "approved", "executed"]);
      const currentExposure = (followerEvents ?? []).reduce(
        (sum, e) => sum + (e.executed_amount_micro ?? e.proposed_amount_micro ?? 0),
        0,
      );
      const proposed = calcCopyAmount(amountMicro, {
        copyRatioBps: setting.copy_ratio_bps,
        maxPerTradeMicro: setting.max_per_trade_micro,
        maxExposureMicro: setting.max_exposure_micro,
        minTradeMicro: setting.min_trade_micro,
        categories: setting.categories,
        enabled: setting.enabled,
      }, currentExposure);
      if (proposed < setting.min_trade_micro) continue;
      const { data: event, error: eventError } = await sb
        .from("copy_events")
        .insert({
          leader_trade_id: trade.id,
          follower_id: setting.follower_id,
          leader_id: walletId,
          market_id: marketId,
          proposed_amount_micro: proposed,
          status: "pending",
          idempotency_key: copyIdempotencyKey(trade.id, setting.follower_id),
        })
        .select("id")
        .single();
      if (!eventError && event) copyEventIds.push(event.id);
      // Unique-violation here means another request already created it; skip.
    }
  }

  return json({ trade, copyEventIds, created: true }, 201);
}
