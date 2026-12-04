/**
 * Backfill — recover trades whose client-side recording was lost.
 *
 * ROOT CAUSE (Dec 2026): POST /api/trades/record is called best-effort
 * from TradeTicket AFTER the swap confirms on-chain. Any failure there —
 * no/expired SIWS token (401), a transient network or server error, or the
 * user navigating away — only sets a small amber note on the success screen.
 * There was no retry, no persistence and no server-side reconciliation, so
 * the trade stayed on-chain but never entered the trades/positions index,
 * and Portfolio showed "No indexed positions yet" for a wallet that held
 * real outcome tokens. Two of the user's trades were lost exactly this way
 * (Dec 3 5 mUSDC YES, Dec 4 500 mUSDC NO); both were recovered by the
 * operator backfill script (scripts/backfill-wallet-trades.ts).
 *
 * This module is the reusable core of the recovery path, shared by the
 * operator script and POST /api/trades/backfill (SIWS-gated, user-triggered
 * from Portfolio). It only DECODES and SCANS — verification still goes
 * through the Phase 1 verifier (`verifyTransaction`) and recording still
 * goes through the atomic `record_trade` RPC, so a backfilled trade is
 * held to exactly the same proof as a live-recorded one.
 */
import { BorshCoder, type Idl } from "@anchor-lang/core";
import bs58 from "bs58";
import type { Connection, ParsedTransactionWithMeta, PublicKey } from "@solana/web3.js";
import { PublicKey as SolanaPublicKey } from "@solana/web3.js";
import pmAmmIdl from "@pm-amm/sdk/idl/pm_amm.json";
import { PROGRAM_ID } from "./constants";

/** Direction -> the side the trade concerns (same table as verify.ts). */
export const DIRECTION_SIDE: Record<string, "yes" | "no"> = {
  usdcToYes: "yes",
  usdcToNo: "no",
  yesToUsdc: "yes",
  noToUsdc: "no",
  yesToNo: "yes",
  noToYes: "no",
};

export function sideForDirection(direction: string): "yes" | "no" | null {
  return DIRECTION_SIDE[direction] ?? null;
}

/**
 * Realised price in bps from VERIFIED deltas, same definition as the record
 * route: a buy pays amountMicro mUSDC for outputMicro tokens; a sell
 * receives outputMicro mUSDC for amountMicro tokens. A cross-side swap has
 * no mUSDC leg, so it has no price in these units (null).
 */
export function priceBpsForTrade(
  direction: string,
  amountMicro: number,
  outputMicro: number,
): number | null {
  if (direction === "usdcToYes" || direction === "usdcToNo") {
    return outputMicro > 0 ? Math.round((amountMicro / outputMicro) * 10_000) : null;
  }
  if (direction === "yesToUsdc" || direction === "noToUsdc") {
    return amountMicro > 0 ? Math.round((outputMicro / amountMicro) * 10_000) : null;
  }
  return null;
}

export interface DecodedSwap {
  /** Market PDA the swap instruction names. */
  marketPda: string;
  /** One of the six SDK SwapDirection strings, camelCase. */
  direction: string;
  /** Decoded amount_in, raw micro-units. */
  amountIn: bigint;
  /** Decoded min_output, raw micro-units. */
  minOutput: bigint;
}

export type DecodeSwapResult =
  | { ok: true; swap: DecodedSwap }
  | { ok: false; reason: string };

let coder: BorshCoder | null = null;
function getCoder(): BorshCoder {
  if (!coder) coder = new BorshCoder(pmAmmIdl as unknown as Idl);
  return coder;
}

/**
 * Account position for `accountName` inside instruction `ixName`, read from
 * the official IDL — never hard-coded (same approach as verify.ts).
 */
function idlAccountIndex(ixName: string, accountName: string): number {
  const idl = pmAmmIdl as unknown as Idl;
  const ix = idl.instructions?.find((i) => i.name === ixName);
  return ix?.accounts?.findIndex((a) => a.name === accountName) ?? -1;
}

/**
 * Decode the single PREDICT `swap` instruction of a parsed transaction.
 * Only top-level instructions are inspected — a swap reached only as an
 * inner instruction is not recognised, exactly like the verifier.
 * Fails closed: an undecodable PREDICT instruction, zero swaps, or more
 * than one swap all return ok:false (amounts cannot be attributed).
 */
export function decodeSwapFromTransaction(
  tx: ParsedTransactionWithMeta,
): DecodeSwapResult {
  const programIdStr = PROGRAM_ID.toBase58();
  const marketIdx = idlAccountIndex("swap", "market");
  if (marketIdx < 0) {
    return { ok: false, reason: "Official IDL has no market account for swap; refusing to decode" };
  }
  let ixCoder: BorshCoder;
  try {
    ixCoder = getCoder();
  } catch (e) {
    return { ok: false, reason: (e as Error).message };
  }
  const found: DecodedSwap[] = [];
  for (const ix of tx.transaction.message.instructions) {
    const programId = (ix as { programId?: { toBase58: () => string } }).programId;
    if (programId?.toBase58() !== programIdStr) continue;
    const data = (ix as { data?: unknown }).data;
    if (typeof data !== "string") {
      return { ok: false, reason: "A PREDICT instruction had no decodable data" };
    }
    let parsed;
    try {
      parsed = ixCoder.instruction.decode(Buffer.from(bs58.decode(data)));
    } catch (e) {
      return { ok: false, reason: `Could not decode a PREDICT instruction: ${(e as Error).message}` };
    }
    if (!parsed) {
      return { ok: false, reason: "A PREDICT instruction did not decode against the official pm-AMM IDL" };
    }
    if (parsed.name !== "swap") continue;
    const ixData = parsed.data as Record<string, unknown>;
    const directionKey =
      Object.keys((ixData.direction ?? {}) as Record<string, unknown>)[0] ?? "";
    const direction = directionKey.charAt(0).toLowerCase() + directionKey.slice(1);
    const amountIn = (ixData.amount_in as { toString: () => string } | null)?.toString();
    const minOutput = (ixData.min_output as { toString: () => string } | null)?.toString();
    if (amountIn === undefined || minOutput === undefined) {
      return { ok: false, reason: "Swap instruction data did not decode amount_in/min_output." };
    }
    const accounts = (ix as { accounts?: { toBase58: () => string }[] }).accounts ?? [];
    const marketPda = accounts[marketIdx]?.toBase58();
    if (!marketPda) {
      return { ok: false, reason: "Swap instruction has no market account" };
    }
    let amountInBn: bigint;
    let minOutputBn: bigint;
    try {
      amountInBn = BigInt(amountIn);
      minOutputBn = BigInt(minOutput);
    } catch {
      return { ok: false, reason: "Swap amount_in/min_output did not parse as integers." };
    }
    found.push({ marketPda, direction, amountIn: amountInBn, minOutput: minOutputBn });
  }
  if (found.length === 0) {
    return { ok: false, reason: "No PREDICT swap instruction in this transaction" };
  }
  if (found.length > 1) {
    return {
      ok: false,
      reason: `Transaction contains ${found.length} swap instructions; cannot attribute amounts to one operation`,
    };
  }
  return { ok: true, swap: found[0] };
}

export interface SwapCandidate {
  signature: string;
  slot: number;
  blockTime: number | null;
  marketPda: string;
  direction: string;
  amountIn: bigint;
  minOutput: bigint;
}

export interface SkippedSignature {
  signature: string;
  reason: string;
}

export interface WalletSwapScan {
  candidates: SwapCandidate[];
  skipped: SkippedSignature[];
  /** True when the scan hit the signature cap (older trades not scanned). */
  capped: boolean;
}

/**
 * Scan a wallet's recent signatures for PREDICT swaps. Returns the
 * decodable swap candidates plus a reason for every signature skipped
 * (failed tx, faucet/claim, undecodable, multi-swap). Callers MUST still
 * verify each candidate with verifyTransaction before recording anything:
 * decoding alone proves nothing about the token-balance deltas.
 */
export async function scanWalletSwaps(
  connection: Connection,
  walletAddress: string | PublicKey,
  limit = 25,
): Promise<WalletSwapScan> {
  const ownerKey =
    typeof walletAddress === "string" ? new SolanaPublicKey(walletAddress) : walletAddress;
  const sigs = await connection.getSignaturesForAddress(ownerKey, { limit });
  const candidates: SwapCandidate[] = [];
  const skipped: SkippedSignature[] = [];
  for (const s of sigs) {
    if (s.err) {
      skipped.push({ signature: s.signature, reason: `Failed on-chain: ${JSON.stringify(s.err)}` });
      continue;
    }
    const tx = await connection.getParsedTransaction(s.signature, {
      commitment: "confirmed",
      maxSupportedTransactionVersion: 0,
    });
    if (!tx) {
      skipped.push({ signature: s.signature, reason: "Transaction not found on RPC" });
      continue;
    }
    const decoded = decodeSwapFromTransaction(tx);
    if (!decoded.ok) {
      skipped.push({ signature: s.signature, reason: decoded.reason });
      continue;
    }
    candidates.push({
      signature: s.signature,
      slot: tx.slot,
      blockTime: tx.blockTime ?? null,
      marketPda: decoded.swap.marketPda,
      direction: decoded.swap.direction,
      amountIn: decoded.swap.amountIn,
      minOutput: decoded.swap.minOutput,
    });
  }
  return { candidates, skipped, capped: sigs.length >= limit };
}
