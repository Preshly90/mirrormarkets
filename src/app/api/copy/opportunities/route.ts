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
import { PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/types";
import { getConnection } from "@/lib/solana/connection";
import { getReadOnlyClient } from "@/lib/predict/client";
import { categorizeMarket } from "@/lib/predict/markets";
import { MUSDC_MINT } from "@/lib/predict/constants";
import { calcCopyAmount, copyIdempotencyKey } from "@/lib/copy/engine";
import { walletUuid } from "@/lib/supabase/server";
import { err, json, readJson, requireSession, serviceOr503, validWallet } from "@/lib/api/http";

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

const BUY_DIRECTIONS = ["usdcToYes", "usdcToNo"] as const;

/**
 * Current copy exposure for a follower, using the ONE definition shared
 * with /api/trades/record and /api/copy/execute: every pending/approved/
 * executed copy event counts at its executed amount once executed, else
 * its proposed amount.
 */
function exposureOf(
  events: { executed_amount_micro: number | null; proposed_amount_micro: number | null }[] | null,
): number {
  return (events ?? []).reduce(
    (sum, e) => sum + (e.executed_amount_micro ?? e.proposed_amount_micro ?? 0),
    0,
  );
}

/**
 * The follower's on-chain mUSDC balance, read from their associated token
 * account (the same source the client-side balance hook reads). Returns
 * null when the balance cannot be read (RPC failure) — the caller then
 * skips the balance check rather than rejecting on an unreadable balance.
 * A wallet with no token account yet genuinely holds 0 mUSDC.
 */
async function followerMusdcBalanceMicro(
  connection: ReturnType<typeof getConnection>,
  followerWallet: string,
): Promise<number | null> {
  try {
    const ata = getAssociatedTokenAddressSync(MUSDC_MINT, new PublicKey(followerWallet));
    const info = await connection.getAccountInfo(ata);
    if (info === null) return 0;
    const bal = await connection.getTokenAccountBalance(ata);
    const n = Number(bal.value.amount);
    return Number.isSafeInteger(n) && n >= 0 ? n : null;
  } catch {
    return null;
  }
}

/** One copy_events row as the duplicate lookup returns it. */
type ExistingEventRow = {
  id: string;
  leader_trade_id: string;
  market_id: number;
  proposed_amount_micro: number;
  status: string;
  created_at: string;
};

/**
 * The existing pending/approved/executed event for a leader trade +
 * follower, if any. Returns { event, error } — error is a message string
 * when the lookup itself failed (500), not when nothing exists.
 */
async function lookupExistingEvent(
  sb: SupabaseClient<Database>,
  leaderTradeId: string,
  followerId: string,
): Promise<{ event: ExistingEventRow | null; error: string | null }> {
  const { data, error } = await sb
    .from("copy_events")
    .select("id, leader_trade_id, market_id, proposed_amount_micro, status, created_at")
    .eq("leader_trade_id", leaderTradeId)
    .eq("follower_id", followerId)
    .in("status", ["pending", "approved", "executed"])
    .maybeSingle();
  if (error) return { event: null, error: `Copy event lookup failed: ${error.message}` };
  return { event: (data as ExistingEventRow | null) ?? null, error: null };
}

/** Shape an existing event exactly like a fresh create's opportunity. */
function shapeOpportunity(
  event: ExistingEventRow,
  leaderTrade: { side: string; amount_micro: number; wallet_address: string },
  marketName: string,
  leaderProfile: { username: string | null; display_name: string | null } | null,
) {
  return {
    event: {
      id: event.id,
      leader_trade_id: event.leader_trade_id,
      market_id: event.market_id,
      proposed_amount_micro: event.proposed_amount_micro,
      status: event.status,
      created_at: event.created_at,
    },
    leaderTrade: {
      side: leaderTrade.side,
      amount_micro: leaderTrade.amount_micro,
      wallet_address: leaderTrade.wallet_address,
    },
    market: { name: marketName },
    leader: leaderProfile
      ? { username: leaderProfile.username, display_name: leaderProfile.display_name }
      : null,
  };
}

/**
 * Answer a POST with an already-existing event: pending/approved events
 * are returned (200) so the caller can open the review modal on them;
 * an executed event is already copied, so the caller gets a clear 409.
 * The leader profile is looked up for the same shaped response a fresh
 * create returns.
 */
async function respondWithExistingEvent(
  sb: SupabaseClient<Database>,
  event: ExistingEventRow,
  leaderTrade: { side: string; amount_micro: number; wallet_address: string },
  leaderId: string,
  marketName: string,
) {
  if (event.status === "executed") {
    return err("You have already copied this trade.", 409);
  }
  const { data: leaderProfile } = await sb
    .from("profiles")
    .select("username, display_name")
    .eq("id", leaderId)
    .maybeSingle();
  return json(
    {
      opportunity: shapeOpportunity(
        event,
        leaderTrade,
        marketName,
        (leaderProfile as { username: string | null; display_name: string | null } | null) ??
          null,
      ),
    },
    200,
  );
}

/**
 * POST /api/copy/opportunities — create a pending copy opportunity for a
 * leader trade that is ALREADY OPEN (a position the leader holds), so a
 * follower can copy it even though no new leader trade was recorded after
 * they followed. This is the manual counterpart of the automatic proposals
 * POST /api/trades/record creates when a leader buy is recorded: same
 * buy-only rule, same sizing (copy engine), same one-event-per-trade
 * idempotency — only the trigger differs (follower request, not a new
 * leader trade).
 *
 * SIWS session required; the follower is always the session wallet.
 * Body: { leaderTradeId }. Nothing else is trusted from the client — all
 * sizing is derived server-side from the leader trade, the follower's
 * enabled copy settings, and their current copy exposure.
 *
 * Validation, in order: (1) leader trade exists (404) and is a recorded
 * BUY — sells and copies-of-copies are rejected; (2) the trade's wallet is
 * the leader and is not the follower (no self-copy); (3) the market is
 * still open (resolved = false and end_ts in the future) — a missing
 * markets row is indexed from the chain first, the way /api/trades/record
 * does it; (4) the follower has ENABLED copy settings for this leader;
 * (5) idempotency: an existing pending/approved event for this leader
 * trade + follower is RETURNED (200, shaped exactly like a fresh create)
 * instead of rejected — /api/trades/record auto-creates such an event for
 * every follower with enabled settings when the leader trade is recorded,
 * so rejecting it would fail the button exactly for the follower who
 * already follows with settings on. An executed event is different: the
 * trade is already copied, so the caller gets a clear 409 ("You have
 * already copied this trade."), not a raw duplicate error. The lookup sits
 * after the settings check so disabled settings still reject, but before
 * sizing: the existing event was sized when it was created, and re-sizing
 * now would count the event against its own exposure and could reject it.
 * (6) sizing via the copy engine — rejected below the minimum trade, or
 * above the follower's on-chain mUSDC balance when that balance is
 * readable; then the insert, whose 23505 race guard re-reads and returns
 * the event another request just created instead of erroring.
 *
 * On success: 201 with { opportunity } shaped exactly like one GET entry;
 * on an existing pending/approved event: 200 with the same shape.
 * No migration: copy_events already carries every column this insert
 * needs (leader_trade_id, follower_id, leader_id, market_id,
 * proposed_amount_micro, status, idempotency_key).
 */
export async function POST(req: NextRequest) {
  const [session, unauthorized] = requireSession(req);
  if (!session) return unauthorized;
  const [sb, notConfigured] = serviceOr503();
  if (!sb) return notConfigured;
  const body = await readJson(req);

  const leaderTradeId = typeof body.leaderTradeId === "string" ? body.leaderTradeId : "";
  if (!leaderTradeId) return err("leaderTradeId is required.", 400);

  const followerId = walletUuid(session.walletAddress);

  // (1) Leader trade must exist and be a recorded BUY.
  const { data: leaderTrade, error: tradeError } = await sb
    .from("trades")
    .select("id, wallet_id, wallet_address, market_id, side, direction, amount_micro, is_copy")
    .eq("id", leaderTradeId)
    .maybeSingle();
  if (tradeError) return err(`Leader trade lookup failed: ${tradeError.message}`, 500);
  if (!leaderTrade) return err("Leader trade not found.", 404);
  if (leaderTrade.is_copy) {
    return err("Leader trade is itself a copy; copies cannot be copied.", 400);
  }
  if (!(BUY_DIRECTIONS as readonly string[]).includes(leaderTrade.direction)) {
    return err("Leader trade is a sell; only buys can be copied.", 400);
  }

  // (2) The trade's wallet is the leader; no self-copy.
  const leaderWallet = leaderTrade.wallet_address;
  if (!leaderWallet) return err("Leader trade has no wallet address.", 500);
  if (leaderWallet === session.walletAddress) {
    return err("You cannot copy your own trade.", 400);
  }
  const leaderId = leaderTrade.wallet_id ?? walletUuid(leaderWallet);

  // (3) Market must still be open: resolved = false and end_ts in the
  // future. A missing markets row is indexed from the chain first, the
  // same way /api/trades/record does it.
  let marketName: string;
  const { data: marketRow, error: marketError } = await sb
    .from("markets")
    .select("market_id, name, resolved, end_ts")
    .eq("market_id", leaderTrade.market_id)
    .maybeSingle();
  if (marketError) return err(`Market lookup failed: ${marketError.message}`, 500);
  if (!marketRow) {
    const client = getReadOnlyClient(getConnection());
    let marketPda: PublicKey;
    try {
      marketPda = client.marketPda(leaderTrade.market_id);
    } catch {
      return err(`Could not derive a market PDA for market ${leaderTrade.market_id}.`, 400);
    }
    const account = await client.fetchMarket(marketPda).catch(() => null);
    if (!account) {
      return err(
        `Market ${leaderTrade.market_id} was not found on-chain; cannot create a copy opportunity.`,
        400,
      );
    }
    marketName = new TextDecoder()
      .decode(new Uint8Array(account.name))
      .replace(/\0/g, "")
      .trim();
    const category = categorizeMarket(marketName);
    const { error: indexError } = await sb.from("markets").upsert(
      {
        market_id: leaderTrade.market_id,
        market_pda: marketPda.toBase58(),
        name: marketName,
        authority: account.authority.toBase58(),
        category,
        end_ts: new Date(account.endTs.toNumber() * 1000).toISOString(),
        resolved: account.resolved,
        winning_side: account.winningSide,
      },
      { onConflict: "market_id" },
    );
    if (indexError) return err(`Could not index market: ${indexError.message}`, 500);
    if (account.resolved) {
      return err(`Market ${leaderTrade.market_id} is resolved; the copy opportunity has expired.`, 400);
    }
    if (account.endTs.toNumber() * 1000 <= Date.now()) {
      return err(`Market ${leaderTrade.market_id} has expired; the copy opportunity has expired.`, 400);
    }
  } else {
    marketName = marketRow.name;
    if (marketRow.resolved) {
      return err(`Market ${leaderTrade.market_id} is resolved; the copy opportunity has expired.`, 400);
    }
    if (!marketRow.end_ts || new Date(marketRow.end_ts).getTime() <= Date.now()) {
      return err(`Market ${leaderTrade.market_id} has expired; the copy opportunity has expired.`, 400);
    }
  }

  // (4) Follower must have ENABLED copy settings for this leader.
  const { data: settings, error: settingsError } = await sb
    .from("copy_settings")
    .select("*")
    .eq("follower_id", followerId)
    .eq("leader_id", leaderId)
    .eq("enabled", true)
    .maybeSingle();
  if (settingsError) return err(`Copy settings lookup failed: ${settingsError.message}`, 500);
  if (!settings) {
    return err("Copy trading is not enabled for this leader.", 400);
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
  if (
    !Number.isSafeInteger(settings.copy_ratio_bps) ||
    settings.copy_ratio_bps < 0 ||
    settings.copy_ratio_bps > 10_000
  ) {
    return err("Copy settings have an invalid copy_ratio_bps.", 500);
  }

  // (5) Idempotency: /api/trades/record auto-creates a pending event for
  // every follower with enabled settings when the leader trade is recorded,
  // so the common case is that one already exists — return it (200) so
  // the button opens the review modal on it. An executed event is already
  // copied: a clear 409, not a raw duplicate error. Sizing is skipped
  // here: the event was sized when created, and re-sizing would count it
  // against its own exposure.
  const { event: existing, error: duplicateError } = await lookupExistingEvent(
    sb,
    leaderTrade.id,
    followerId,
  );
  if (duplicateError) return err(duplicateError, 500);
  if (existing) {
    return respondWithExistingEvent(sb, existing, leaderTrade, leaderId, marketName);
  }

  // (6) Sizing via the copy engine, with the execute route's exposure
  // definition. Rejected below the minimum trade, or above the follower's
  // on-chain mUSDC balance when that balance is readable.
  const { data: followerEvents, error: exposureError } = await sb
    .from("copy_events")
    .select("proposed_amount_micro, executed_amount_micro, status")
    .eq("follower_id", followerId)
    .in("status", ["pending", "approved", "executed"]);
  if (exposureError) {
    return err(`Could not read follower copy exposure: ${exposureError.message}`, 500);
  }
  const currentExposure = exposureOf(followerEvents);
  const proposed = calcCopyAmount(
    leaderTrade.amount_micro,
    {
      copyRatioBps: settings.copy_ratio_bps,
      maxPerTradeMicro: settings.max_per_trade_micro,
      maxExposureMicro: settings.max_exposure_micro,
      minTradeMicro: settings.min_trade_micro,
      categories: settings.categories,
      enabled: settings.enabled,
    },
    currentExposure,
  );
  if (proposed < settings.min_trade_micro) {
    return err(
      `Proposed copy size ${proposed} micro is below the minimum trade size ${settings.min_trade_micro} micro.`,
      400,
    );
  }
  const balance = await followerMusdcBalanceMicro(getConnection(), session.walletAddress);
  if (balance !== null && proposed > balance) {
    return err(
      `Insufficient mUSDC balance for the proposed copy size ${proposed} micro; balance is ${balance} micro.`,
      400,
    );
  }

  // Insert exactly one pending event, with the same columns (and the same
  // "<leader_trade_id>:<follower_id>" idempotency key) the record_trade
  // RPC uses for its proposals.
  const { data: inserted, error: insertError } = await sb
    .from("copy_events")
    .insert({
      leader_trade_id: leaderTrade.id,
      follower_id: followerId,
      leader_id: leaderId,
      market_id: leaderTrade.market_id,
      proposed_amount_micro: proposed,
      status: "pending",
      idempotency_key: copyIdempotencyKey(leaderTrade.id, followerId),
    })
    .select("id, leader_trade_id, market_id, proposed_amount_micro, status, created_at")
    .single();
  if (insertError) {
    if (insertError.code === "23505") {
      // A concurrent request created it first: re-read and return it
      // (200 for pending/approved, 409 if already executed) instead of
      // erroring on a duplicate the caller did nothing wrong to hit.
      const { event: raced, error: raceLookupError } = await lookupExistingEvent(
        sb,
        leaderTrade.id,
        followerId,
      );
      if (raceLookupError) return err(raceLookupError, 500);
      if (raced) {
        return respondWithExistingEvent(sb, raced, leaderTrade, leaderId, marketName);
      }
      return err("A copy opportunity already exists for this leader trade.", 400);
    }
    return err(`Could not create copy opportunity: ${insertError.message}`, 500);
  }
  if (!inserted) return err("Could not create copy opportunity.", 500);

  const { data: leaderProfile } = await sb
    .from("profiles")
    .select("username, display_name")
    .eq("id", leaderId)
    .maybeSingle();

  return json(
    {
      opportunity: shapeOpportunity(
        inserted as ExistingEventRow,
        leaderTrade,
        marketName,
        (leaderProfile as { username: string | null; display_name: string | null } | null) ??
          null,
      ),
    },
    201,
  );
}
