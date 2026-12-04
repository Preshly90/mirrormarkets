/**
 * POST /api/copy/execute — record a follower's copy trade AFTER verifying
 * the follower's own signature on-chain. The swap itself is signed
 * client-side by the follower; this endpoint only verifies + records.
 *
 * SIWS session required (Finding 3): the session wallet must be the
 * event's follower wallet.
 *
 * Idempotent (Finding 1): the browser records the follower trade through
 * /api/trades/record FIRST and then calls this endpoint with the same
 * signature, so an already-recorded trade with this signature is accepted
 * when — and only when — every field matches the copy event (wallet,
 * market, side, copy flag, leader trade, amount). Any mismatch is a 409.
 *
 * Server-side caps (Finding 5): the executed amount must not exceed the
 * event's proposed amount or the follower's CURRENT copy settings
 * (max per trade, min trade, enabled, category allow-list, max exposure
 * recalculated server-side). The transaction itself is verified with the
 * operation-specific verifier: it must be the claimed swap, for this
 * market/side/direction, with exactly the accepted USDC input amount.
 *
 * Verified output (Phase 2): the follower trade is stored with the ACTUAL
 * on-chain output from the verifier (`verification.swap.outputMicro`) —
 * never `expected_out_micro: null` and never the leader's price. A
 * verification result without swap deltas fails closed before anything is
 * written. Rows this path inserted before this fix are the only rows with
 * a null output; they are NOT backfilled (no verified delta exists for
 * them after the fact) — only new rows carry verified outputs.
 *
 * The event update is conditional on the status the request saw; if no row
 * is updated, another request already consumed the event and this one
 * reports a conflict instead of a false success.
 * Rejects duplicates (already executed) and expired/resolved markets.
 *
 * Transient RPC failures are retried inside this request instead of
 * leaving the event pending for an identical retry. The public devnet
 * endpoint rate-limits hard (429) and a just-landed transaction may not
 * be indexed yet on the server's node, so the on-chain verification uses
 * verifyTransactionWithRetry with a bounded server budget (the modal's
 * own client-side verification already retried for exactly this reason;
 * this route did not, which is how the demo video's first execute call
 * left the event pending while the modal showed confirmed), and the
 * market fetch retries thrown errors. If the conditional update still
 * matches no row, the event is re-read: a concurrent request may have
 * flipped it with this exact signature and amount, in which case the
 * executed state is returned instead of a false 409.
 */
import type { NextRequest } from "next/server";
import { getConnection } from "@/lib/solana/connection";
import { verifyTransactionWithRetry } from "@/lib/predict/verify";
import { getReadOnlyClient } from "@/lib/predict/client";
import { marketState } from "@/lib/predict/pm-amm-helpers";
import { err, json, readJson, requireSession, serviceOr503 } from "@/lib/api/http";
import { ensureProfile } from "@/lib/api/profiles";

export const dynamic = "force-dynamic";

const BUY_DIRECTIONS = ["usdcToYes", "usdcToNo"] as const;

/**
 * Current copy exposure for a follower, using the ONE definition shared
 * with /api/trades/record: every pending/approved/executed copy event
 * counts at its executed amount once executed, else its proposed amount.
 */
function exposureOf(events: { executed_amount_micro: number | null; proposed_amount_micro: number | null }[] | null): number {
  return (events ?? []).reduce(
    (sum, e) => sum + (e.executed_amount_micro ?? e.proposed_amount_micro ?? 0),
    0,
  );
}

/**
 * Market fetch with a bounded retry for transient RPC failures (429 /
 * timeout on the public devnet endpoint, which rate-limits hard). Only
 * thrown errors are retried — a null account genuinely does not exist and
 * returns immediately. Returns null when every attempt failed, so the
 * caller reports "market not found" exactly as before.
 */
async function fetchMarketWithRetry<T>(
  fetch: () => Promise<T | null>,
  attempts = 3,
  delayMs = 500,
): Promise<T | null> {
  for (let i = 0; i < attempts; i++) {
    try {
      return await fetch();
    } catch {
      if (i < attempts - 1) await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  return null;
}

export async function POST(req: NextRequest) {
  const [session, unauthorized] = requireSession(req);
  if (!session) return unauthorized;
  const [sb, notConfigured] = serviceOr503();
  if (!sb) return notConfigured;
  const body = await readJson(req);

  const copyEventId = typeof body.copyEventId === "string" ? body.copyEventId : "";
  const followerSignature =
    typeof body.followerSignature === "string" ? body.followerSignature : "";
  const executedAmountMicro = Number(body.executedAmountMicro);
  if (!copyEventId) return err("copyEventId is required.", 400);
  if (!followerSignature) return err("followerSignature is required.", 400);
  if (!Number.isSafeInteger(executedAmountMicro) || executedAmountMicro <= 0) {
    return err("executedAmountMicro must be a positive safe integer (raw micro-units).", 400);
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
  if (followerWallet !== session.walletAddress) {
    return err("The SIWS session wallet must be the follower wallet.", 403);
  }

  const { data: leaderTrade } = await sb
    .from("trades")
    .select("*")
    .eq("id", event.leader_trade_id)
    .maybeSingle();
  if (!leaderTrade) return err("Leader trade not found.", 400);
  // Copy events are only created for leader buys (Finding 4); a legacy
  // sell event has no buy execution path and must not execute as a buy.
  if (!(BUY_DIRECTIONS as readonly string[]).includes(leaderTrade.direction)) {
    return err("This copy event is for a leader sell; sells cannot be copied.", 400);
  }

  // ---- Finding 5: server-side amount caps (browser checks are not a boundary). ----
  if (!Number.isSafeInteger(event.proposed_amount_micro) || event.proposed_amount_micro <= 0) {
    return err("Copy event has an invalid proposed amount.", 500);
  }
  if (executedAmountMicro > event.proposed_amount_micro) {
    return err(
      `Executed amount ${executedAmountMicro} exceeds the proposed copy amount ${event.proposed_amount_micro}.`,
      400,
    );
  }
  const { data: settings } = await sb
    .from("copy_settings")
    .select("*")
    .eq("follower_id", event.follower_id)
    .eq("leader_id", event.leader_id)
    .maybeSingle();
  if (!settings) {
    return err("No copy settings found for this follower and leader.", 400);
  }
  if (!settings.enabled) {
    return err("Copy trading is disabled for this leader.", 400);
  }
  for (const [label, value] of [
    ["max_per_trade_micro", settings.max_per_trade_micro],
    ["min_trade_micro", settings.min_trade_micro],
    ["max_exposure_micro", settings.max_exposure_micro],
  ] as const) {
    if (!Number.isSafeInteger(value) || value <= 0) {
      return err(`Copy settings have an invalid ${label}.`, 500);
    }
  }
  if (executedAmountMicro > settings.max_per_trade_micro) {
    return err(
      `Executed amount ${executedAmountMicro} exceeds the max per trade ${settings.max_per_trade_micro}.`,
      400,
    );
  }
  if (executedAmountMicro < settings.min_trade_micro) {
    return err(
      `Executed amount ${executedAmountMicro} is below the minimum trade ${settings.min_trade_micro}.`,
      400,
    );
  }
  const { data: marketRow } = await sb
    .from("markets")
    .select("category")
    .eq("market_id", event.market_id)
    .maybeSingle();
  if (!marketRow) {
    return err(`Market ${event.market_id} is not indexed; cannot check the copy allow-list.`, 400);
  }
  if (!settings.categories.includes(marketRow.category)) {
    return err(`Market category "${marketRow.category}" is not in the copy allow-list.`, 400);
  }
  const { data: followerEvents } = await sb
    .from("copy_events")
    .select("proposed_amount_micro, executed_amount_micro, status")
    .eq("follower_id", event.follower_id)
    .in("status", ["pending", "approved", "executed"]);
  const currentExposure = exposureOf(followerEvents);
  // This event already counts at its proposed amount (it is pending); the
  // exposure after execution swaps the proposed amount for the executed one.
  const exposureAfter = currentExposure - event.proposed_amount_micro + executedAmountMicro;
  if (exposureAfter > settings.max_exposure_micro) {
    return err(
      `Copy exposure after this trade (${exposureAfter}) exceeds the max exposure ${settings.max_exposure_micro}.`,
      400,
    );
  }

  // Market must still be live on-chain. The fetch retries transient RPC
  // failures (see fetchMarketWithRetry): a 429/timeout used to be
  // reported as "market not found" and left the event pending.
  const connection = getConnection();
  const client = getReadOnlyClient(connection);
  const marketPda = client.marketPda(event.market_id);
  const account = await fetchMarketWithRetry(() => client.fetchMarket(marketPda));
  if (!account) return err(`Market ${event.market_id} was not found on-chain.`, 400);
  const state = marketState(account);
  if (state.resolved || state.expired) {
    await sb
      .from("copy_events")
      .update({ status: "expired", failure_reason: "Market resolved or expired before execution." })
      .eq("id", event.id);
    return err("Market is resolved or expired; the copy opportunity has expired.", 400);
  }

  // Verify the follower's own transaction on-chain — operation-specific:
  // it must be the claimed swap, for this market/side/direction, with
  // exactly the accepted USDC input amount (Finding 5). Retried with a
  // bounded server budget (3 attempts, 1s apart): the transaction landed
  // seconds ago and the server's RPC node may not have indexed it yet, or
  // may 429 — a single-shot fetch here used to 400 and leave the event
  // pending while the trade was already recorded. Only the transient
  // cases are retried; a definitive mismatch fails fast.
  const verification = await verifyTransactionWithRetry(
    connection,
    followerSignature,
    {
      expectedSigner: followerWallet,
      expected: {
        operation: "swap",
        marketId: event.market_id,
        side: leaderTrade.side,
        direction: leaderTrade.direction,
        amountMicro: executedAmountMicro,
      },
    },
    { attempts: 3, delayMs: 1000 },
  );
  if (!verification.ok) {
    return err(`Follower transaction verification failed: ${verification.error}`, 400);
  }
  // The verifier returns the ACTUAL on-chain token deltas. A result without
  // them cannot be recorded with a verified output — fail closed rather
  // than inserting a row with expected_out_micro NULL (see the header).
  const swap = verification.swap;
  if (!swap) {
    return err("Transaction verification did not return verified on-chain swap amounts; refusing to record.", 500);
  }
  if (swap.inputMicro !== executedAmountMicro) {
    return err("Verified on-chain input amount does not match executedAmountMicro.", 500);
  }
  const actualOutMicro = swap.outputMicro;
  // Realised price from the verified deltas (a copy is always a buy: the
  // follower pays executedAmountMicro mUSDC for actualOutMicro tokens).
  // The leader's price_bps is the leader's execution, not this trade's.
  const priceBps = Math.round((executedAmountMicro / actualOutMicro) * 10_000);

  await ensureProfile(sb, followerWallet);

  // ---- Finding 1: idempotent trade record. ----
  // The browser records the trade via /api/trades/record first, so the
  // signature is usually already here. Accept that row ONLY when every
  // field matches this copy event; any mismatch is a genuine conflict.
  const tradeMatchesEvent = (row: {
    wallet_id: string;
    wallet_address: string;
    market_id: number;
    side: string;
    is_copy: boolean;
    leader_trade_id: string | null;
    amount_micro: number;
  }): boolean =>
    row.wallet_id === event.follower_id &&
    row.wallet_address === followerWallet &&
    row.market_id === event.market_id &&
    row.side === leaderTrade.side &&
    row.is_copy === true &&
    row.leader_trade_id === event.leader_trade_id &&
    row.amount_micro === executedAmountMicro;

  const { data: existingTrade } = await sb
    .from("trades")
    .select("*")
    .eq("signature", followerSignature)
    .maybeSingle();
  let trade = existingTrade ?? null;
  if (existingTrade) {
    if (!tradeMatchesEvent(existingTrade)) {
      return err("This follower signature is already recorded for a different trade.", 409);
    }
  } else {
    const { data: inserted, error: tradeError } = await sb
      .from("trades")
      .insert({
        signature: followerSignature,
        wallet_id: event.follower_id,
        wallet_address: followerWallet,
        market_id: event.market_id,
        side: leaderTrade.side,
        direction: leaderTrade.direction,
        amount_micro: executedAmountMicro,
        expected_out_micro: actualOutMicro,
        fee_micro: null,
        price_bps: priceBps,
        status: "confirmed",
        slot: verification.slot ?? null,
        is_copy: true,
        leader_trade_id: leaderTrade.id,
      })
      .select()
      .single();
    if (tradeError) {
      if (tradeError.code === "23505") {
        // A concurrent request inserted it first: re-read and re-check.
        const { data: raced } = await sb
          .from("trades")
          .select("*")
          .eq("signature", followerSignature)
          .maybeSingle();
        if (raced && tradeMatchesEvent(raced)) {
          trade = raced;
        } else {
          return err("This follower signature is already recorded for a different trade.", 409);
        }
      } else {
        return err(`Could not record follower trade: ${tradeError.message}`, 500);
      }
    } else {
      trade = inserted;
    }
  }

  // Conditional update: only the request that still sees the event in its
  // original status may consume it. No row updated = another request
  // already consumed it — report a conflict, never a false success.
  const { data: updated, error: updateError } = await sb
    .from("copy_events")
    .update({
      status: "executed",
      executed_amount_micro: executedAmountMicro,
      follower_signature: followerSignature,
    })
    .eq("id", event.id)
    .eq("status", event.status)
    .select("id")
    .maybeSingle();
  if (updateError) return err(`Trade recorded but event update failed: ${updateError.message}`, 500);
  if (!updated) {
    // No row matched the conditional update — usually another request
    // consumed the event first (e.g. a retry overlapping a slow first
    // call). Re-read before reporting a conflict: if the event is now
    // executed with THIS signature and amount, the copy did execute and
    // this request reports the executed state instead of a false 409.
    const { data: reread } = await sb
      .from("copy_events")
      .select("*")
      .eq("id", event.id)
      .maybeSingle();
    if (
      reread &&
      reread.status === "executed" &&
      reread.follower_signature === followerSignature &&
      reread.executed_amount_micro === executedAmountMicro
    ) {
      return json({ event: reread, trade });
    }
    return err("This copy event was already consumed by another request.", 409);
  }

  return json({ event: { ...event, status: "executed", executed_amount_micro: executedAmountMicro, follower_signature: followerSignature }, trade });
}
