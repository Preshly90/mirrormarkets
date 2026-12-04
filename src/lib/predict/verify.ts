/**
 * On-chain transaction verification. The server never records a trade on a
 * frontend claim alone: it fetches the transaction and confirms it succeeded
 * and invoked the pm-AMM program. Used by /api/trades/record,
 * /api/claims/record, /api/copy/execute, and by the QA scripts. A signature
 * that does not verify is never recorded.
 *
 * WHAT THE OPERATION-SPECIFIC CHECK PROVES (when `opts.expected` is passed):
 * - The transaction exists, is confirmed, and succeeded on-chain
 *   (`meta.err` is null).
 * - It contains exactly one top-level instruction that decodes — with the
 *   OFFICIAL pm-AMM IDL shipped by @pm-amm/sdk (`@pm-amm/sdk/idl/pm_amm.json`,
 *   decoded by Anchor's BorshCoder; no hand-written discriminators) — to the
 *   expected operation (`swap` or `claim_winnings`).
 * - That instruction's `market` account (account position taken from the IDL,
 *   not hard-coded) equals the market PDA derived from the submitted
 *   `marketId` via the SDK (`deriveMarketPda`), and its `signer` account is
 *   the expected wallet (which must also be a signer on the transaction).
 * - Swap: the decoded direction matches the submitted direction (and the
 *   submitted side), the decoded `amount_in` equals the submitted
 *   `amountMicro` exactly, the signer's input-token balance fell by exactly
 *   `amountMicro`, and the signer's output-token balance rose by at least the
 *   decoded `min_output` (the slippage bound the user actually signed).
 *   On success the verifier RETURNS those actual on-chain deltas
 *   (`swap.inputMicro` / `swap.outputMicro`, with both token mints and the
 *   signed `min_output`) so callers derive stored amounts, prices and P&L
 *   from the chain instead of trusting a client-supplied quote.
 * - Claim: the signer's YES and NO token balances only decrease (both sides
 *   are burned by claimWinnings), at least one of them does decrease, and the
 *   signer's mUSDC balance rises by exactly one side's burned amount — i.e.
 *   the payout is 1 mUSDC per winning token, with the winning side being
 *   whichever side's burn matches the payout. On success the verifier
 *   RETURNS the actual burns and payout (`claim.*`).
 *
 * WHAT IT STILL DOES NOT PROVE:
 * - Fair pricing. A swap is accepted with any output >= the signed
 *   `min_output`; the realised price is whatever the chain produced, and
 *   callers must derive it from the returned `swap` deltas
 *   (input / output), never from a client-supplied `expectedOutMicro` /
 *   `priceBps`. There is no separate on-chain AMM fee transfer to verify:
 *   the 2% pm-AMM fee is already netted inside the realised output, so the
 *   only fee the verifier can report directly is the Solana network fee
 *   (`swap.txFeeLamports`, from `tx.meta.fee`). No `feeMicro` in mUSDC is
 *   fabricated from the balances.
 * - Market-account state. The market PDA is derived deterministically, not
 *   re-read; the program itself validates the account (the transaction
 *   succeeded), but this verifier does not check reserves, expiry, or the
 *   winning side — the claim route reads the winning side separately.
 * - Inner instructions / CPI. Only top-level instructions are inspected.
 *   A swap/claim reached only as an inner instruction is not recognised.
 * - Attribution inside a bundled transaction. Token deltas are aggregated
 *   per (owner, mint) over the WHOLE transaction, so they cannot attribute
 *   amounts to one instruction when several token-moving instructions are
 *   bundled. A bundled extra swap/transfer changes the deltas and fails the
 *   checks, which is the safe direction, but the error will blame the amounts
 *   rather than naming the extra instruction.
 * - Wallet ownership beyond the signature. The signer must match the claimed
 *   wallet, but binding the request to a SIWS session is the route's job
 *   (Finding 3), not this verifier's.
 * - RPC honesty. Pre/post token balances come from the configured RPC node;
 *   a malicious or compromised RPC could fabricate them.
 *
 * WITHOUT `opts.expected` (legacy callers: the client-side pre-flight checks
 * in the portfolio page, TradeTicket and CopyModal, plus QA scripts) the check
 * succeeded, invoked the PREDICT program, and (optionally) was signed by the
 * expected wallet. It proves NOTHING about which operation, market, side,
 * direction, or amount the transaction was. Do not treat a legacy verification
 * as proof of a specific trade or claim.
 */
import { BorshCoder, type Idl } from "@anchor-lang/core";
import { deriveMarketPda, deriveNoMint, deriveYesMint, type SwapDirection } from "@pm-amm/sdk";
import pmAmmIdl from "@pm-amm/sdk/idl/pm_amm.json";
import bs58 from "bs58";
import type { Connection, ParsedTransactionWithMeta } from "@solana/web3.js";
import { MUSDC_MINT, PROGRAM_ID } from "./constants";

/**
 * Actual on-chain token movements of a verified swap, derived from the
 * signer's pre/post token balances — never from the request body.
 * `inputMicro` is the amount the signer paid, `outputMicro` what the signer
 * actually received (net of the pm-AMM fee, which has no separate on-chain
 * transfer). `txFeeLamports` is the Solana network fee (`tx.meta.fee`).
 */
export interface VerifiedSwap {
  inputMicro: number;
  outputMicro: number;
  inputMint: string;
  outputMint: string;
  minOutputMicro: number;
  txFeeLamports: number | null;
}

/**
 * Actual on-chain token movements of a verified claimWinnings claim.
 * `winningSide` is null when both sides burned the same amount as the
 * payout, so the winning side cannot be told apart from the deltas alone.
 */
export interface VerifiedClaim {
  yesBurnMicro: number;
  noBurnMicro: number;
  payoutMicro: number;
  winningSide: "yes" | "no" | null;
}

export interface TxVerification {
  ok: boolean;
  slot?: number;
  error?: string;
  /** Present on a verified swap (expected.operation === "swap"). */
  swap?: VerifiedSwap;
  /** Present on a verified claim (expected.operation === "claim"). */
  claim?: VerifiedClaim;
}

/**
 * The specific operation the caller claims this transaction performed.
 * `side` is cross-checked against `direction` for swaps
 * (usdcToYes/yesToUsdc/yesToNo => "yes", usdcToNo/noToUsdc/noToYes => "no").
 * For claims the submitted `side` cannot be checked from the instruction
 * (claimWinnings burns both sides), so it is not part of this object.
 */
export interface ExpectedOperation {
  operation: "swap" | "claim";
  marketId: number;
  /** Swap only: must be one of the six SDK SwapDirection strings. */
  direction?: string;
  /** Swap only: the side the trade concerns; cross-checked vs direction. */
  side?: "yes" | "no";
  /** Swap only: decoded `amount_in` and the input-token delta must equal this. */
  amountMicro?: number;
}

/** Lazily built once: Anchor's instruction coder over the official IDL. */
let coder: BorshCoder | null = null;
let coderError: string | null = null;
function getCoder(): BorshCoder {
  if (coder) return coder;
  if (coderError) throw new Error(coderError);
  try {
    coder = new BorshCoder(pmAmmIdl as unknown as Idl);
    return coder;
  } catch (e) {
    coderError = `Could not build the pm-AMM instruction coder from the official IDL: ${(e as Error).message}`;
    throw new Error(coderError);
  }
}

/**
 * Account position for `accountName` inside instruction `ixName`, read from
 * the official IDL — never hard-coded. Returns -1 when the IDL has no such
 * account (treated as a verification failure by callers).
 */
function idlAccountIndex(ixName: string, accountName: string): number {
  const idl = pmAmmIdl as unknown as Idl;
  const ix = idl.instructions?.find((i) => i.name === ixName);
  return ix?.accounts?.findIndex((a) => a.name === accountName) ?? -1;
}

interface DecodedPredictIx {
  name: string;
  data: Record<string, unknown>;
  accounts: { toBase58: () => string }[];
}

/**
 * Decode every top-level PREDICT instruction in the transaction with the
 * official IDL coder. An undecodable PREDICT instruction fails closed: the
 * transaction cannot be proven to be the claimed operation.
 */
function decodePredictInstructions(
  tx: ParsedTransactionWithMeta,
): { decoded: DecodedPredictIx[]; error?: string } {
  const programIdStr = PROGRAM_ID.toBase58();
  const ixCoder = getCoder();
  const decoded: DecodedPredictIx[] = [];
  for (const ix of tx.transaction.message.instructions) {
    const programId = (ix as { programId?: { toBase58: () => string } }).programId;
    if (programId?.toBase58() !== programIdStr) continue;
    const data = (ix as { data?: unknown }).data;
    if (typeof data !== "string") {
      return { decoded, error: "A PREDICT instruction had no decodable data" };
    }
    let parsed;
    try {
      parsed = ixCoder.instruction.decode(Buffer.from(bs58.decode(data)));
    } catch (e) {
      return { decoded, error: `Could not decode a PREDICT instruction: ${(e as Error).message}` };
    }
    if (!parsed) {
      return {
        decoded,
        error: "A PREDICT instruction did not decode against the official pm-AMM IDL",
      };
    }
    const accounts = (ix as { accounts?: { toBase58: () => string }[] }).accounts ?? [];
    decoded.push({ name: parsed.name, data: parsed.data as Record<string, unknown>, accounts });
  }
  return { decoded };
}

/**
 * Net token-balance change for `owner` + `mint` across the whole transaction
 * (post minus pre, in raw base units). Returns null when the owner holds no
 * account for that mint in either the pre or the post balances.
 */
function tokenDelta(
  tx: ParsedTransactionWithMeta,
  owner: string,
  mint: string,
): bigint | null {
  const sum = (list: { owner?: string; mint: string; uiTokenAmount: { amount: string } }[] | null | undefined) =>
    (list ?? [])
      .filter((b) => b.owner === owner && b.mint === mint)
      .reduce((acc, b) => acc + BigInt(b.uiTokenAmount.amount), BigInt(0));
  const pre = tx.meta?.preTokenBalances;
  const post = tx.meta?.postTokenBalances;
  const seen =
    (pre ?? []).some((b) => b.owner === owner && b.mint === mint) ||
    (post ?? []).some((b) => b.owner === owner && b.mint === mint);
  if (!seen) return null;
  return sum(post) - sum(pre);
}

/** Direction -> input token, output token, and the side the trade concerns. */
const DIRECTION_META: Record<SwapDirection, { input: "usdc" | "yes" | "no"; output: "usdc" | "yes" | "no"; side: "yes" | "no" }> = {
  usdcToYes: { input: "usdc", output: "yes", side: "yes" },
  usdcToNo: { input: "usdc", output: "no", side: "no" },
  yesToUsdc: { input: "yes", output: "usdc", side: "yes" },
  noToUsdc: { input: "no", output: "usdc", side: "no" },
  yesToNo: { input: "yes", output: "no", side: "yes" },
  noToYes: { input: "no", output: "yes", side: "no" },
};

function isSwapDirection(value: string): value is SwapDirection {
  return value in DIRECTION_META;
}

function bnToBigInt(value: unknown): bigint | null {
  if (value === null || value === undefined) return null;
  try {
    return BigInt(value.toString());
  } catch {
    return null;
  }
}

/**
 * A token-balance delta is only usable as a stored amount when it fits in
 * a JS safe integer (Postgres bigint holds more, but the app reads these
 * columns back as JS numbers — a delta above 2^53-1 could not round-trip
 * exactly). Returns null when the value is too large to represent safely.
 */
function bigIntToSafeNumber(value: bigint): number | null {
  if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < -BigInt(Number.MAX_SAFE_INTEGER)) {
    return null;
  }
  return Number(value);
}

function fail(error: string): TxVerification {
  return { ok: false, error };
}

/**
 * Verify a swap/claim transaction on devnet.
 * Checks: the transaction exists, is confirmed, has no error (meta.err null),
 * and invokes the pm-AMM program. Optionally also checks the signer.
 * When `opts.expected` is passed, additionally proves the operation, market,
 * direction, amounts and token-balance deltas described in the header above.
 */
export async function verifyTransaction(
  connection: Connection,
  signature: string,
  opts: { expectedSigner?: string; expected?: ExpectedOperation } = {},
): Promise<TxVerification> {
  let tx;
  try {
    tx = await connection.getParsedTransaction(signature, {
      commitment: "confirmed",
      maxSupportedTransactionVersion: 0,
    });
  } catch (e) {
    return { ok: false, error: `RPC error fetching tx: ${(e as Error).message}` };
  }
  if (!tx) return { ok: false, error: "Transaction not found on devnet" };
  if (tx.meta?.err) return { ok: false, error: `Transaction failed on-chain: ${JSON.stringify(tx.meta.err)}` };

  const programIdStr = PROGRAM_ID.toBase58();
  const invoked = tx.transaction.message.instructions.some((ix) => {
    const pid = (ix as { programId?: { toBase58: () => string } }).programId;
    return pid?.toBase58() === programIdStr;
  });
  if (!invoked) return { ok: false, error: "Transaction did not invoke the PREDICT pm-AMM program" };

  if (opts.expectedSigner) {
    const signers = tx.transaction.message.accountKeys
      .filter((k) => k.signer)
      .map((k) => k.pubkey.toBase58());
    if (!signers.includes(opts.expectedSigner)) {
      return { ok: false, error: "Transaction was not signed by the expected wallet" };
    }
  }

  const expected = opts.expected;
  if (!expected) return { ok: true, slot: tx.slot };

  // ---- Operation-specific verification (fail closed on any mismatch). ----
  if (!Number.isInteger(expected.marketId) || expected.marketId < 0) {
    return fail("expected.marketId must be a non-negative integer.");
  }
  let marketPda;
  try {
    marketPda = deriveMarketPda(PROGRAM_ID, expected.marketId);
  } catch {
    return fail(`Could not derive a market PDA for marketId ${expected.marketId}.`);
  }
  const marketPdaStr = marketPda.toBase58();

  let decodeResult;
  try {
    decodeResult = decodePredictInstructions(tx);
  } catch (e) {
    return fail((e as Error).message);
  }
  if (decodeResult.error) return fail(decodeResult.error);
  const decoded = decodeResult.decoded;
  if (decoded.length === 0) {
    return fail("Transaction invoked the PREDICT program but no PREDICT instruction could be decoded");
  }

  const ixName = expected.operation === "swap" ? "swap" : "claim_winnings";
  const matching = decoded.filter((d) => d.name === ixName);
  if (matching.length === 0) {
    const found = [...new Set(decoded.map((d) => d.name))].join(", ");
    return fail(
      `Transaction contains no ${ixName} instruction for this ${expected.operation} (decoded PREDICT instructions: ${found})`,
    );
  }
  if (matching.length > 1) {
    return fail(`Transaction contains ${matching.length} ${ixName} instructions; cannot attribute amounts to one operation`);
  }
  const opIx = matching[0];

  const marketIdx = idlAccountIndex(ixName, "market");
  const signerIdx = idlAccountIndex(ixName, "signer");
  if (marketIdx < 0 || signerIdx < 0) {
    return fail(`Official IDL has no market/signer account for ${ixName}; refusing to verify`);
  }
  if (opIx.accounts[marketIdx]?.toBase58() !== marketPdaStr) {
    return fail(
      `${ixName} instruction is for a different market (expected market PDA ${marketPdaStr} for marketId ${expected.marketId})`,
    );
  }
  if (opts.expectedSigner && opIx.accounts[signerIdx]?.toBase58() !== opts.expectedSigner) {
    return fail(`${ixName} instruction was not signed by the expected wallet`);
  }

  const signer = opts.expectedSigner;
  // Filled by the branch below on success; returned so callers can store
  // chain-derived amounts instead of client-supplied ones.
  let swap: VerifiedSwap | undefined;
  let claim: VerifiedClaim | undefined;
  if (expected.operation === "swap") {
    if (!expected.direction || !isSwapDirection(expected.direction)) {
      return fail("expected.direction must be one of the six swap directions.");
    }
    if (!Number.isInteger(expected.amountMicro) || (expected.amountMicro as number) <= 0) {
      return fail("expected.amountMicro must be a positive integer.");
    }
    const meta = DIRECTION_META[expected.direction];
    if (expected.side && expected.side !== meta.side) {
      return fail(
        `Submitted side '${expected.side}' does not match direction '${expected.direction}' (expected side '${meta.side}').`,
      );
    }
    // Decoded direction is the IDL enum form, e.g. { UsdcToYes: {} }.
    const directionKey = Object.keys((opIx.data.direction ?? {}) as Record<string, unknown>)[0] ?? "";
    const decodedDirection =
      directionKey.charAt(0).toLowerCase() + directionKey.slice(1);
    if (decodedDirection !== expected.direction) {
      return fail(
        `Swap direction mismatch: transaction swapped '${decodedDirection || "?"}', submitted direction was '${expected.direction}'.`,
      );
    }
    const amountIn = bnToBigInt(opIx.data.amount_in);
    const minOutput = bnToBigInt(opIx.data.min_output);
    if (amountIn === null || minOutput === null) {
      return fail("Swap instruction data did not decode amount_in/min_output.");
    }
    if (amountIn !== BigInt(expected.amountMicro as number)) {
      return fail(
        `Swap amount_in mismatch: transaction swapped ${amountIn.toString()} micro-units, submitted amountMicro was ${expected.amountMicro}.`,
      );
    }
    if (!signer) return fail("expectedSigner is required to verify swap token-balance deltas.");
    const mintFor = (kind: "usdc" | "yes" | "no") =>
      kind === "usdc" ? MUSDC_MINT.toBase58() : kind === "yes" ? deriveYesMint(PROGRAM_ID, marketPda).toBase58() : deriveNoMint(PROGRAM_ID, marketPda).toBase58();
    const inputDelta = tokenDelta(tx, signer, mintFor(meta.input));
    const outputDelta = tokenDelta(tx, signer, mintFor(meta.output));
    if (inputDelta === null) {
      return fail("No token-balance record for the signer's input token in this transaction.");
    }
    if (inputDelta !== -amountIn) {
      return fail(
        `Input token-balance delta mismatch: signer balance changed by ${inputDelta.toString()}, expected ${(-amountIn).toString()} (amount_in).`,
      );
    }
    if (outputDelta === null) {
      return fail("No token-balance record for the signer's output token in this transaction.");
    }
    if (outputDelta <= BigInt(0)) {
      return fail("Output token balance did not increase for the signer.");
    }
    if (outputDelta < minOutput) {
      return fail(
        `Output token-balance delta ${outputDelta.toString()} is below the signed min_output ${minOutput.toString()}.`,
      );
    }
    // All gates passed: return the ACTUAL on-chain deltas. The caller must
    // store these, never a client-supplied quote. Deltas above the safe
    // integer range cannot round-trip through the app's JS numbers, so the
    // verification fails closed instead of returning a lossy amount.
    const inputMicro = bigIntToSafeNumber(amountIn);
    const outputMicro = bigIntToSafeNumber(outputDelta);
    const minOutputMicro = bigIntToSafeNumber(minOutput);
    if (inputMicro === null || outputMicro === null || minOutputMicro === null) {
      return fail(
        "Swap token amounts exceed Number.MAX_SAFE_INTEGER; refusing to return a lossy amount.",
      );
    }
    const txFee = tx.meta?.fee;
    swap = {
      inputMicro,
      outputMicro,
      inputMint: mintFor(meta.input),
      outputMint: mintFor(meta.output),
      minOutputMicro,
      txFeeLamports: typeof txFee === "number" && Number.isSafeInteger(txFee) ? txFee : null,
    };
  } else {
    // Claim: claimWinnings burns ALL of the wallet's YES and NO tokens and
    // pays 1 mUSDC per winning token. The winning side is whichever side's
    // burned amount equals the mUSDC payout.
    if (!signer) return fail("expectedSigner is required to verify claim token-balance deltas.");
    const yesDelta = tokenDelta(tx, signer, deriveYesMint(PROGRAM_ID, marketPda).toBase58());
    const noDelta = tokenDelta(tx, signer, deriveNoMint(PROGRAM_ID, marketPda).toBase58());
    const collateralDelta = tokenDelta(tx, signer, MUSDC_MINT.toBase58());
    if (yesDelta === null || noDelta === null) {
      return fail("No token-balance record for the signer's YES/NO tokens in this transaction.");
    }
    if (yesDelta > BigInt(0) || noDelta > BigInt(0)) {
      return fail("Claim must only burn YES/NO tokens; a YES or NO balance increased.");
    }
    const yesBurn = -yesDelta;
    const noBurn = -noDelta;
    if (yesBurn === BigInt(0) && noBurn === BigInt(0)) {
      return fail("Claim burned no YES or NO tokens.");
    }
    if (collateralDelta === null) {
      return fail("No token-balance record for the signer's mUSDC in this transaction.");
    }
    if (collateralDelta < BigInt(0)) {
      return fail("Claim decreased the signer's mUSDC balance instead of paying out.");
    }
    if (collateralDelta !== yesBurn && collateralDelta !== noBurn) {
      return fail(
        `Claim payout mismatch: mUSDC increased by ${collateralDelta.toString()}, but YES burn was ${yesBurn.toString()} and NO burn was ${noBurn.toString()} (payout must equal one side's burn at 1 mUSDC per winning token).`,
      );
    }
    const yesBurnMicro = bigIntToSafeNumber(yesBurn);
    const noBurnMicro = bigIntToSafeNumber(noBurn);
    const payoutMicro = bigIntToSafeNumber(collateralDelta);
    if (yesBurnMicro === null || noBurnMicro === null || payoutMicro === null) {
      return fail(
        "Claim token amounts exceed Number.MAX_SAFE_INTEGER; refusing to return a lossy amount.",
      );
    }
    claim = {
      yesBurnMicro,
      noBurnMicro,
      payoutMicro,
      // When both sides burned the same amount the payout matches both,
      // so the winning side cannot be told apart from the deltas alone.
      winningSide:
        payoutMicro === yesBurnMicro && payoutMicro === noBurnMicro
          ? null
          : payoutMicro === yesBurnMicro
            ? "yes"
            : "no",
    };
  }

  return {
    ok: true,
    slot: tx.slot,
    ...(swap ? { swap } : {}),
    ...(claim ? { claim } : {}),
  };
}

const NOT_FOUND_ERROR = "Transaction not found on devnet";

export interface VerifyRetryOptions {
  /** Total attempts including the first (default 8 — ~35s of waiting). */
  attempts?: number;
  /** Delay between attempts in ms (default 5000). */
  delayMs?: number;
  /** Injectable sleep for tests (default setTimeout). */
  sleep?: (ms: number) => Promise<void>;
}

/**
 * verifyTransaction with retries for slow RPC indexing.
 *
 * Only the transient cases are retried: the transaction is not yet indexed
 * ("Transaction not found") or the fetch itself failed ("RPC error fetching
 * tx"). A confirmed on-chain failure (meta.err) and any operation / market /
 * direction / amount mismatch fail fast — retrying cannot change those.
 * Used by the client-side verify step in TradeTicket/CopyModal and by the
 * sent-trade recovery helper, where a single fetch can miss a transaction
 * that has in fact landed.
 */
export async function verifyTransactionWithRetry(
  connection: Connection,
  signature: string,
  opts: { expectedSigner?: string; expected?: ExpectedOperation } = {},
  retryOpts: VerifyRetryOptions = {},
): Promise<TxVerification> {
  const attempts = retryOpts.attempts ?? 8;
  const delayMs = retryOpts.delayMs ?? 5000;
  const sleep =
    retryOpts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let last: TxVerification = { ok: false, error: NOT_FOUND_ERROR };
  for (let i = 0; i < attempts; i++) {
    const result = await verifyTransaction(connection, signature, opts);
    if (result.ok) return result;
    const err = result.error ?? "";
    const transient = err === NOT_FOUND_ERROR || err.startsWith("RPC error fetching tx:");
    if (!transient) return result;
    last = result;
    if (i < attempts - 1) await sleep(delayMs);
  }
  return last;
}
