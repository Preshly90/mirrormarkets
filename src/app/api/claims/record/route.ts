/**
 * POST /api/claims/record — record a claimWinnings claim ONLY after the
 * server verifies its signature on-chain (confirmed, no error, invokes the
 * pm-AMM program, signed by the claimed wallet). On success: marks every
 * unclaimed position row for this wallet+market claimed (claimWinnings burns
 * both sides' tokens atomically), zeroes their balances and cost basis, and
 * realises the P&L — see computeClaimSettlement in src/lib/claims.ts.
 * Re-recording an already-claimed position returns created: false.
 * On verification failure: 400 with the reason, nothing recorded.
 */
import type { NextRequest } from "next/server";
import { getConnection } from "@/lib/solana/connection";
import { verifyTransaction } from "@/lib/predict/verify";
import { getReadOnlyClient } from "@/lib/predict/client";
import { computeClaimSettlement } from "@/lib/claims";
import { walletUuid } from "@/lib/supabase/server";
import { err, json, readJson, serviceOr503, validWallet } from "@/lib/api/http";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const [sb, notConfigured] = serviceOr503();
  if (!sb) return notConfigured;
  const body = await readJson(req);

  const walletAddress = validWallet(body.walletAddress);
  if (!walletAddress) return err("walletAddress must be a valid Solana address.", 400);
  const signature = typeof body.signature === "string" ? body.signature : "";
  if (!signature) return err("signature is required.", 400);
  const marketId = Number(body.marketId);
  if (!Number.isInteger(marketId) || marketId < 0) {
    return err("marketId must be a non-negative integer.", 400);
  }
  const side = body.side === "yes" || body.side === "no" ? body.side : null;
  if (!side) return err("side must be 'yes' or 'no'.", 400);

  // 1. Verify on-chain FIRST. Nothing is recorded on a failed verification.
  const verification = await verifyTransaction(getConnection(), signature, {
    expectedSigner: walletAddress,
    expected: { operation: "claim", marketId },
  });
  if (!verification.ok) {
    return err(`Transaction verification failed: ${verification.error}`, 400);
  }

  const walletId = walletUuid(walletAddress);
  const { data: rows, error: rowsError } = await sb
    .from("positions")
    .select("*")
    .eq("wallet_id", walletId)
    .eq("market_id", marketId);
  if (rowsError) return err(`Could not read positions: ${rowsError.message}`, 500);
  if (!rows || rows.length === 0) {
    return err(`No indexed position for market ${marketId}; nothing to claim.`, 400);
  }
  if (rows.every((r) => r.claimed)) {
    return json({ claimedMicro: 0, signature, created: false });
  }

  // 2. The market's winning side, from the chain (authoritative).
  const client = getReadOnlyClient(getConnection());
  let marketPda;
  try {
    marketPda = client.marketPda(marketId);
  } catch {
    return err(`Could not derive a market PDA for marketId ${marketId}.`, 400);
  }
  const account = await client.fetchMarket(marketPda).catch(() => null);
  if (!account) {
    return err(`Market ${marketId} was not found on-chain; cannot record the claim.`, 400);
  }
  const winningSide = account.winningSide as 0 | 1 | 2;
  if (winningSide === 0) {
    return err(`Market ${marketId} is not resolved yet; nothing is claimable.`, 400);
  }

  // 3. Settle every unclaimed row for this wallet+market.
  const settlement = computeClaimSettlement(rows, winningSide);
  if (!settlement) {
    return err("No winning tokens to claim for this wallet on this market.", 400);
  }
  for (const update of settlement.updates) {
    // `id` is the row selector, not an updatable column.
    const { id, ...fields } = update;
    const { error } = await sb.from("positions").update(fields).eq("id", id);
    if (error) return err(`Could not record claim: ${error.message}`, 500);
  }
  return json({ claimedMicro: settlement.payoutMicro, signature, created: true }, 201);
}
