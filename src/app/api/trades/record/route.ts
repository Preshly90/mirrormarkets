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
 *
 * TRUST MODEL (Workstream B — trade ledger):
 * - Amounts, prices and realised P&L come from the VERIFIED on-chain token
 *   deltas the verifier returns (`verification.swap`), never from the
 *   request body. Client-supplied `expectedOutMicro` / `feeMicro` /
 *   `priceBps` are validated as safe integers when present and then
 *   DISCARDED — a client that lies about its quote, fee or price changes
 *   nothing stored. `fee_micro` is stored as NULL: there is no separate
 *   on-chain mUSDC fee transfer (the 2% pm-AMM fee is netted inside the
 *   realised output), so no fee is fabricated; the Solana network fee is
 *   available on the verifier result (`swap.txFeeLamports`) but is not a
 *   trade-leg amount and is not stored in the trades table.
 * - Copy attribution is validated server-side: `isCopy` requires a real
 *   leader trade (not itself a copy, not the caller's own trade, a leader
 *   buy on the same market/side) AND a server-side copy instruction — an
 *   enabled copy_settings row for this follower+leader, or a copy_event
 *   for this leader trade + follower. A forged leaderTradeId is rejected.
 * - The ledger write (trade insert + position update + copy events) is a
 *   SINGLE atomic Supabase RPC (`public.record_trade`, migration 0007):
 *   a failure anywhere writes nothing — no partial ledger.
 * - Cross-side swaps (yesToNo/noToYes) are recorded, but they touch no
 *   position and create no copy events: they move outcome tokens between
 *   sides without changing the wallet's mUSDC cost basis, so they must not
 *   affect positions or performance metrics.
 */
import type { NextRequest } from "next/server";
import { PublicKey } from "@solana/web3.js";
import { getConnection } from "@/lib/solana/connection";
import { verifyTransaction } from "@/lib/predict/verify";
import { getReadOnlyClient } from "@/lib/predict/client";
import { categorizeMarket } from "@/lib/predict/markets";
import { calcCopyAmount } from "@/lib/copy/engine";
import { walletUuid } from "@/lib/supabase/server";
import { err, json, readJson, requireSession, serviceOr503, validWallet } from "@/lib/api/http";
import { ensureProfile } from "@/lib/api/profiles";

export const dynamic = "force-dynamic";

const BUY_DIRECTIONS = ["usdcToYes", "usdcToNo"] as const;
const SELL_DIRECTIONS = ["yesToUsdc", "noToUsdc"] as const;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Parse a body value as a safe integer, or null when it is not one.
 * Accepts JSON numbers and integer strings; rejects booleans, floats,
 * non-numeric strings and anything above Number.MAX_SAFE_INTEGER.
 * (A JSON number already past 2^53 has lost precision before parsing and
 * cannot be detected here — the safe-integer gate is the defence for
 * everything that survives parsing intact.)
 */
function safeInt(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) ? value : null;
  }
  if (typeof value === "string" && /^-?\d+$/.test(value)) {
    const n = Number(value);
    return Number.isSafeInteger(n) ? n : null;
  }
  return null;
}

/** One copy-event proposal for the record_trade RPC (amounts pre-computed here). */
interface CopyEventProposal {
  follower_id: string;
  proposed_amount_micro: number;
}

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
  const marketId = safeInt(body.marketId);
  if (marketId === null || marketId < 0) {
    return err("marketId must be a non-negative safe integer.", 400);
  }
  const side = body.side === "yes" || body.side === "no" ? body.side : null;
  if (!side) return err("side must be 'yes' or 'no'.", 400);
  const direction = typeof body.direction === "string" ? body.direction : "";
  const knownDirections = [...BUY_DIRECTIONS, ...SELL_DIRECTIONS, "yesToNo", "noToYes"];
  if (!knownDirections.includes(direction)) {
    return err(`direction must be one of ${knownDirections.join(", ")}.`, 400);
  }
  const amountMicro = safeInt(body.amountMicro);
  if (amountMicro === null || amountMicro <= 0) {
    return err("amountMicro must be a positive safe integer (raw micro-units).", 400);
  }
  // Client-supplied quote metadata is NEVER trusted for storage or math.
  // Validate it as a safe integer when present (an unsafe value is a
  // malformed request) and then discard it — the verified on-chain deltas
  // below are the only amounts stored.
  for (const [label, value] of [
    ["expectedOutMicro", body.expectedOutMicro],
    ["feeMicro", body.feeMicro],
    ["priceBps", body.priceBps],
  ] as const) {
    if (value !== undefined && value !== null && safeInt(value) === null) {
      return err(`${label} must be a safe integer when present.`, 400);
    }
  }
  const isCopy = body.isCopy === true;
  const leaderTradeId =
    typeof body.leaderTradeId === "string" && body.leaderTradeId ? body.leaderTradeId : null;
  if (isCopy && (!leaderTradeId || !UUID_RE.test(leaderTradeId))) {
    return err("leaderTradeId must be a recorded trade id (UUID) for a copy trade.", 400);
  }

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
  // The verifier returns the ACTUAL on-chain token deltas. A result without
  // them cannot be recorded — fail closed rather than falling back to any
  // client-supplied number.
  const swap = verification.swap;
  if (!swap) {
    return err("Transaction verification did not return verified on-chain swap amounts; refusing to record.", 500);
  }
  if (swap.inputMicro !== amountMicro) {
    return err("Verified on-chain input amount does not match amountMicro.", 500);
  }
  // The realised output, from the chain. Stored as expected_out_micro (the
  // column's readers already treat it as the outcome tokens / mUSDC the
  // trade actually received) and used for every derived number below.
  const actualOutMicro = swap.outputMicro;

  // 2. Idempotency: a signature already recorded returns the existing row.
  const { data: existingTrade } = await sb
    .from("trades")
    .select("*")
    .eq("signature", signature)
    .maybeSingle();
  if (existingTrade) return json({ trade: existingTrade, copyEventIds: [], created: false });

  await ensureProfile(sb, walletAddress);
  const walletId = walletUuid(walletAddress);

  // 3. Copy attribution (isCopy only): the claimed leader trade must exist,
  // be a leader buy on this market/side, not itself a copy, not the
  // caller's own trade — AND there must be a server-side copy instruction
  // for it (an enabled copy_settings row, or a copy_event for this leader
  // trade + follower). A forged leaderTradeId fails here.
  let validatedLeaderTradeId: string | null = null;
  if (isCopy && leaderTradeId) {
    const { data: leaderTrade, error: leaderError } = await sb
      .from("trades")
      .select("id, wallet_id, wallet_address, market_id, side, direction, is_copy")
      .eq("id", leaderTradeId)
      .maybeSingle();
    if (leaderError) return err(`Leader trade lookup failed: ${leaderError.message}`, 500);
    if (!leaderTrade) return err("leaderTradeId does not match a recorded trade.", 400);
    if (leaderTrade.is_copy) {
      return err("leaderTradeId refers to a copy trade; copies cannot be copied.", 400);
    }
    if (leaderTrade.wallet_id === walletId) {
      return err("A trade cannot copy itself.", 400);
    }
    if (leaderTrade.market_id !== marketId || leaderTrade.side !== side) {
      return err("leaderTradeId does not match this trade's market and side.", 400);
    }
    if (!(BUY_DIRECTIONS as readonly string[]).includes(leaderTrade.direction)) {
      return err("leaderTradeId is not a leader buy; only buys can be copied.", 400);
    }
    const [{ data: settings, error: settingsError }, { data: copyEvent, error: eventError }] =
      await Promise.all([
        sb
          .from("copy_settings")
          .select("id")
          .eq("follower_id", walletId)
          .eq("leader_id", leaderTrade.wallet_id)
          .eq("enabled", true)
          .maybeSingle(),
        sb
          .from("copy_events")
          .select("id")
          .eq("leader_trade_id", leaderTrade.id)
          .eq("follower_id", walletId)
          .in("status", ["pending", "approved", "executed"])
          .maybeSingle(),
      ]);
    if (settingsError) return err(`Copy settings lookup failed: ${settingsError.message}`, 500);
    if (eventError) return err(`Copy event lookup failed: ${eventError.message}`, 500);
    if (!settings && !copyEvent) {
      return err("No enabled copy setting or copy event authorizes copying this leader trade.", 400);
    }
    validatedLeaderTradeId = leaderTrade.id;
  }

  // 4. Market row (FK target) — index it from the chain if missing.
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

  // 5. Realised price, derived from the verified deltas (mUSDC leg /
  //    token leg, the same definition as the quote's avgPrice). A buy pays
  //    amountMicro mUSDC for actualOutMicro tokens; a sell receives
  //    actualOutMicro mUSDC for amountMicro tokens. A cross-side swap has
  //    no mUSDC leg, so it has no price in these units (null).
  const isBuy = (BUY_DIRECTIONS as readonly string[]).includes(direction);
  const isSell = (SELL_DIRECTIONS as readonly string[]).includes(direction);
  const priceBps =
    isBuy
      ? Math.round((amountMicro / actualOutMicro) * 10_000)
      : isSell
        ? Math.round((actualOutMicro / amountMicro) * 10_000)
        : null;

  // 6. Copy-event proposals for a leader buy (computed here, inserted
  //    atomically by the RPC in step 7). Skip copy trades themselves (no
  //    copy-of-copy), and skip sells and cross-side swaps entirely
  //    (Finding 4): the copy UI only buys, so a leader sell must not create
  //    an opportunity the follower would execute as a buy. Sell / cross-side
  //    copying is unsupported until a follower-side execution flow, sizing
  //    model, and tests exist for it.
  const proposals: CopyEventProposal[] = [];
  if (!isCopy && isBuy) {
    const { data: settings, error: settingsError } = await sb
      .from("copy_settings")
      .select("*")
      .eq("leader_id", walletId)
      .eq("enabled", true);
    if (settingsError) return err(`Could not read copy settings: ${settingsError.message}`, 500);
    for (const setting of settings ?? []) {
      if (!setting.categories.includes(marketCategory)) continue;
      await ensureProfile(sb, setting.follower_wallet);
      const { data: followerEvents, error: exposureError } = await sb
        .from("copy_events")
        .select("proposed_amount_micro, executed_amount_micro, status")
        .eq("follower_id", setting.follower_id)
        .in("status", ["pending", "approved", "executed"]);
      if (exposureError) {
        return err(`Could not read follower copy exposure: ${exposureError.message}`, 500);
      }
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
      proposals.push({
        follower_id: setting.follower_id,
        proposed_amount_micro: proposed,
      });
    }
  }

  // 7. Atomic ledger write: trade + position + copy events in ONE database
  //    transaction (public.record_trade, migration 0007). If the position
  //    update or any copy-event insert fails, the trade row is rolled back
  //    with it — a failed ledger write can never leave a partial ledger.
  //    fee_micro is NULL (see the header: no separate on-chain fee transfer).
  const { data: rpcResult, error: rpcError } = await sb.rpc("record_trade", {
    p_signature: signature,
    p_wallet_id: walletId,
    p_wallet_address: walletAddress,
    p_market_id: marketId,
    p_side: side,
    p_direction: direction,
    p_amount_micro: amountMicro,
    p_expected_out_micro: actualOutMicro,
    p_fee_micro: null,
    p_price_bps: priceBps,
    p_slot: verification.slot ?? null,
    p_is_copy: isCopy,
    p_leader_trade_id: validatedLeaderTradeId,
    p_copy_events: proposals.length > 0 ? proposals : null,
  });
  if (rpcError) return err(`Could not record trade: ${rpcError.message}`, 500);
  const result = rpcResult as {
    created?: boolean;
    trade?: Record<string, unknown> | null;
    copy_event_ids?: string[] | null;
  } | null;
  if (!result || !result.trade) {
    return err("Trade recording returned no trade row.", 500);
  }
  if (!result.created) {
    // A concurrent request recorded this signature first (the RPC's
    // atomic idempotency path): return the existing row, as before.
    return json({ trade: result.trade, copyEventIds: [], created: false });
  }
  return json(
    { trade: result.trade, copyEventIds: result.copy_event_ids ?? [], created: true },
    201,
  );
}
