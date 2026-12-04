/**
 * POST /api/trades/backfill — recover trades whose client-side recording
 * was lost, from the chain.
 *
 * A trade confirms on-chain and then TradeTicket POSTs to /api/trades/record
 * best-effort. When that POST fails (no/expired SIWS token, transient
 * network or server error, navigation away) the trade never enters the
 * trades/positions index and Portfolio shows nothing for it — even though
 * the wallet holds real outcome tokens. This endpoint rebuilds the missing
 * rows from the chain, on demand, for the session wallet only:
 *
 *   1. Scan the wallet's recent signatures (cap 25) and decode the
 *      PREDICT swap in each (shared decoder in lib/predict/backfill).
 *   2. Verify EACH candidate with the Phase 1 verifier (verifyTransaction,
 *      full expected operation) — the same proof the live record route
 *      requires. A candidate that does not verify is reported as failed,
 *      never recorded.
 *   3. Skip signatures already in `trades` (idempotent — re-running the
 *      sync records nothing twice).
 *   4. Index the market row from the chain when missing, then record the
 *      trade + position atomically through public.record_trade (migration
 *      0007) with the VERIFIED on-chain deltas only. No copy events are
 *      created: a backfilled trade is hours/days old, so a "pending" copy
 *      opportunity for it would be stale — live leader buys still create
 *      copy events through /api/trades/record.
 *
 * SIWS session required (Finding 3): the wallet must be the session wallet.
 * Nothing is ever signed or moved here — this only reads the chain and
 * writes verified index rows.
 */
import type { NextRequest } from "next/server";
import { PublicKey } from "@solana/web3.js";
import { getConnection } from "@/lib/solana/connection";
import { verifyTransaction } from "@/lib/predict/verify";
import { getReadOnlyClient } from "@/lib/predict/client";
import { categorizeMarket } from "@/lib/predict/markets";
import {
  priceBpsForTrade,
  scanWalletSwaps,
  sideForDirection,
} from "@/lib/predict/backfill";
import { walletUuid } from "@/lib/supabase/server";
import { err, json, readJson, requireSession, serviceOr503, validWallet } from "@/lib/api/http";
import { ensureProfile } from "@/lib/api/profiles";

export const dynamic = "force-dynamic";

/** Signatures scanned per backfill request (RPC-friendly cap). */
export const BACKFILL_SIGNATURE_LIMIT = 25;

interface BackfilledTrade {
  signature: string;
  marketId: number;
  side: string;
  direction: string;
  amountMicro: number;
  outputMicro: number;
}

interface SkippedTrade {
  signature: string;
  reason: string;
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

  // 1. Scan recent signatures for decodable PREDICT swaps.
  let scan;
  try {
    scan = await scanWalletSwaps(getConnection(), walletAddress, BACKFILL_SIGNATURE_LIMIT);
  } catch (e) {
    return err(`Could not scan wallet signatures: ${(e as Error).message}`, 500);
  }

  const recorded: BackfilledTrade[] = [];
  const alreadyRecorded: SkippedTrade[] = [];
  const skipped: SkippedTrade[] = [...scan.skipped.map((s) => ({ signature: s.signature, reason: s.reason }))];
  const failed: SkippedTrade[] = [];

  const walletId = walletUuid(walletAddress);
  const client = getReadOnlyClient(getConnection());

  for (const candidate of scan.candidates) {
    const fail = (reason: string) => failed.push({ signature: candidate.signature, reason });
    const skip = (reason: string) => skipped.push({ signature: candidate.signature, reason });
    if (!candidate.marketPda) {
      skip("Swap instruction has no market account");
      continue;
    }
    let marketPda: PublicKey;
    try {
      marketPda = new PublicKey(candidate.marketPda);
    } catch {
      skip(`Bad market PDA ${candidate.marketPda}`);
      continue;
    }
    // 2. Market account -> marketId + index fields. A swap on a market
    //    that no longer exists on-chain cannot be attributed; skip it.
    const account = await client.fetchMarket(marketPda).catch(() => null);
    if (!account) {
      skip(`Market account ${candidate.marketPda} not found on-chain`);
      continue;
    }
    let marketId: number;
    try {
      marketId = account.marketId.toNumber();
    } catch {
      skip(`Market ${candidate.marketPda} has a marketId above the safe-integer range`);
      continue;
    }
    const side = sideForDirection(candidate.direction);
    if (!side) {
      skip(`Unknown swap direction ${candidate.direction}`);
      continue;
    }
    if (candidate.amountIn <= BigInt(0) || candidate.amountIn > BigInt(Number.MAX_SAFE_INTEGER)) {
      skip("Swap amount_in is out of the safe-integer range");
      continue;
    }
    const amountMicro = Number(candidate.amountIn);
    // 3. Verify on-chain FIRST — same proof as the live record route.
    const verification = await verifyTransaction(getConnection(), candidate.signature, {
      expectedSigner: walletAddress,
      expected: {
        operation: "swap",
        marketId,
        side,
        direction: candidate.direction,
        amountMicro,
      },
    });
    if (!verification.ok || !verification.swap) {
      fail(`Transaction verification failed: ${verification.error ?? "no verified swap amounts"}`);
      continue;
    }
    if (verification.swap.inputMicro !== amountMicro) {
      fail(
        `Verified on-chain input ${verification.swap.inputMicro} does not match decoded amount_in ${amountMicro}`,
      );
      continue;
    }
    const outputMicro = verification.swap.outputMicro;
    const priceBps = priceBpsForTrade(candidate.direction, amountMicro, outputMicro);

    // 4. Idempotency: already recorded -> report, write nothing.
    const { data: existingTrade } = await sb
      .from("trades")
      .select("id")
      .eq("signature", candidate.signature)
      .maybeSingle();
    if (existingTrade) {
      alreadyRecorded.push({ signature: candidate.signature, reason: "Trade already recorded" });
      continue;
    }

    // 5. Index the market row when missing (same fields as the record route).
    await ensureProfile(sb, walletAddress);
    const name = new TextDecoder()
      .decode(new Uint8Array(account.name))
      .replace(/\0/g, "")
      .trim();
    const { error: marketError } = await sb.from("markets").upsert(
      {
        market_id: marketId,
        market_pda: marketPda.toBase58(),
        name,
        authority: account.authority.toBase58(),
        category: categorizeMarket(name),
        end_ts: new Date(account.endTs.toNumber() * 1000).toISOString(),
        resolved: account.resolved,
        winning_side: account.winningSide,
      },
      { onConflict: "market_id" },
    );
    if (marketError) {
      fail(`Could not index market: ${marketError.message}`);
      continue;
    }

    // 6. Atomic ledger write with VERIFIED amounts only. No copy events:
    //    a backfilled trade is stale as a copy opportunity (see header).
    const { data: rpcResult, error: rpcError } = await sb.rpc("record_trade", {
      p_signature: candidate.signature,
      p_wallet_id: walletId,
      p_wallet_address: walletAddress,
      p_market_id: marketId,
      p_side: side,
      p_direction: candidate.direction,
      p_amount_micro: amountMicro,
      p_expected_out_micro: outputMicro,
      p_fee_micro: null,
      p_price_bps: priceBps,
      p_slot: verification.slot ?? null,
      p_is_copy: false,
      p_leader_trade_id: null,
      p_copy_events: null,
    });
    if (rpcError) {
      fail(`Could not record trade: ${rpcError.message}`);
      continue;
    }
    const result = rpcResult as { created?: boolean; trade?: Record<string, unknown> | null } | null;
    if (!result || !result.trade) {
      fail("Trade recording returned no trade row.");
      continue;
    }
    if (!result.created) {
      // A concurrent request recorded this signature first.
      alreadyRecorded.push({ signature: candidate.signature, reason: "Trade already recorded" });
      continue;
    }
    recorded.push({
      signature: candidate.signature,
      marketId,
      side,
      direction: candidate.direction,
      amountMicro,
      outputMicro,
    });
  }

  return json({
    recorded,
    alreadyRecorded,
    skipped,
    failed,
    scanned: scan.candidates.length + scan.skipped.length,
    capped: scan.capped,
  });
}
