/**
 * POST /api/copy/execute — record a follower's copy trade AFTER verifying
 * the follower's own signature on-chain. The swap itself is signed
 * client-side by the follower; this endpoint only verifies + records.
 * Rejects duplicates (already executed) and expired/resolved markets.
 */
import type { NextRequest } from "next/server";
import { getConnection } from "@/lib/solana/connection";
import { verifyTransaction } from "@/lib/predict/verify";
import { getReadOnlyClient } from "@/lib/predict/client";
import { marketState } from "@/lib/predict/pm-amm-helpers";
import { err, json, readJson, serviceOr503, validWallet } from "@/lib/api/http";
import { ensureProfile } from "@/lib/api/profiles";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const [sb, notConfigured] = serviceOr503();
  if (!sb) return notConfigured;
  const body = await readJson(req);

  const copyEventId = typeof body.copyEventId === "string" ? body.copyEventId : "";
  const followerSignature =
    typeof body.followerSignature === "string" ? body.followerSignature : "";
  const executedAmountMicro = Number(body.executedAmountMicro);
  if (!copyEventId) return err("copyEventId is required.", 400);
  if (!followerSignature) return err("followerSignature is required.", 400);
  if (!Number.isInteger(executedAmountMicro) || executedAmountMicro <= 0) {
    return err("executedAmountMicro must be a positive integer (raw micro-units).", 400);
  }

  const { data: event, error: eventError } = await sb
    .from("copy_events")
    .select("*")
    .eq("id", copyEventId)
    .maybeSingle();
  if (eventError) return err(`Copy event lookup failed: ${eventError.message}`, 500);
  if (!event) return err("Copy event not found.", 404);
  if (event.status === "executed") {
    return err("This copy event has already been executed.", 409);
  }
  if (event.status !== "pending" && event.status !== "approved") {
    return err(`Copy event is ${event.status}; it cannot be executed.`, 409);
  }

  const { data: followerProfile } = await sb
    .from("profiles")
    .select("wallet_address")
    .eq("id", event.follower_id)
    .maybeSingle();
  const followerWallet = followerProfile?.wallet_address ?? null;
  if (!followerWallet) return err("Follower profile not found.", 400);

  // Duplicate signature: the follower's trade may already be recorded.
  const { data: existingTrade } = await sb
    .from("trades")
    .select("*")
    .eq("signature", followerSignature)
    .maybeSingle();
  if (existingTrade) {
    return err("This follower signature has already been recorded.", 409);
  }

  // Market must still be live on-chain.
  const connection = getConnection();
  const client = getReadOnlyClient(connection);
  const marketPda = client.marketPda(event.market_id);
  const account = await client.fetchMarket(marketPda).catch(() => null);
  if (!account) return err(`Market ${event.market_id} was not found on-chain.`, 400);
  const state = marketState(account);
  if (state.resolved || state.expired) {
    await sb
      .from("copy_events")
      .update({ status: "expired", failure_reason: "Market resolved or expired before execution." })
      .eq("id", event.id);
    return err("Market is resolved or expired; the copy opportunity has expired.", 400);
  }

  // Verify the follower's own transaction on-chain.
  const verification = await verifyTransaction(connection, followerSignature, {
    expectedSigner: followerWallet,
  });
  if (!verification.ok) {
    return err(`Follower transaction verification failed: ${verification.error}`, 400);
  }

  const { data: leaderTrade } = await sb
    .from("trades")
    .select("*")
    .eq("id", event.leader_trade_id)
    .maybeSingle();
  if (!leaderTrade) return err("Leader trade not found.", 400);

  await ensureProfile(sb, followerWallet);

  const { data: trade, error: tradeError } = await sb
    .from("trades")
    .insert({
      signature: followerSignature,
      wallet_id: event.follower_id,
      wallet_address: followerWallet,
      market_id: event.market_id,
      side: leaderTrade.side,
      direction: leaderTrade.direction,
      amount_micro: executedAmountMicro,
      expected_out_micro: null,
      fee_micro: null,
      price_bps: leaderTrade.price_bps,
      status: "confirmed",
      slot: verification.slot ?? null,
      is_copy: true,
      leader_trade_id: leaderTrade.id,
    })
    .select()
    .single();
  if (tradeError) {
    if (tradeError.code === "23505") {
      return err("This follower signature has already been recorded.", 409);
    }
    return err(`Could not record follower trade: ${tradeError.message}`, 500);
  }

  const { error: updateError } = await sb
    .from("copy_events")
    .update({
      status: "executed",
      executed_amount_micro: executedAmountMicro,
      follower_signature: followerSignature,
    })
    .eq("id", event.id)
    .eq("status", event.status);
  if (updateError) return err(`Trade recorded but event update failed: ${updateError.message}`, 500);

  return json({ event: { ...event, status: "executed", executed_amount_micro: executedAmountMicro, follower_signature: followerSignature }, trade });
}
