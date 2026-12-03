/**
 * Recovery for a trade whose send appeared to fail.
 *
 * The pm-AMM SDK sends with Anchor's `provider.sendAndConfirm`, which only
 * returns the signature on success: when confirmation times out on a slow
 * connection the signature is lost and the caller cannot tell whether the
 * transaction landed. It usually did — the user in Dec 2026 saw exactly
 * this: the app reported "nothing was spent" while the swap was confirmed
 * on-chain.
 *
 * This helper re-checks on-chain instead of trusting the send error: it
 * looks at the wallet's most recent signatures and verifies each one
 * against the attempted operation (market, direction, amount, side, signer)
 * with the operation-specific verifier. Only a transaction that landed
 * during THIS attempt (blockTime >= notBeforeSecs) can match, so an
 * identical earlier trade is never mistaken for this one.
 *
 * Bounded and fail-safe: any RPC error returns null, never throws.
 */
import { PublicKey, type Connection } from "@solana/web3.js";
import { verifyTransactionWithRetry } from "./verify";

export interface RecoverSentTradeParams {
  walletAddress: string;
  marketId: number;
  /** One of the six SDK SwapDirection strings, e.g. "usdcToNo". */
  direction: string;
  amountMicro: number;
  side: "yes" | "no";
  /**
   * Unix seconds: only signatures with blockTime >= this are considered.
   * Callers pass the attempt start time (minus a few seconds of clock
   * margin). Defaults to 5 minutes ago.
   */
  notBeforeSecs?: number;
  /** How many recent signatures to inspect (default 3). */
  limit?: number;
  /** Verify retries per candidate signature (default 3). */
  verifyAttempts?: number;
  /** Delay between verify retries in ms (default 4000). */
  verifyDelayMs?: number;
}

export async function recoverSentTrade(
  connection: Connection,
  params: RecoverSentTradeParams,
): Promise<string | null> {
  try {
    const limit = params.limit ?? 3;
    const notBefore = params.notBeforeSecs ?? Math.floor(Date.now() / 1000) - 300;
    let signatures;
    try {
      signatures = await connection.getSignaturesForAddress(
        new PublicKey(params.walletAddress),
        { limit },
      );
    } catch {
      return null;
    }
    for (const entry of signatures ?? []) {
      // A failed transaction is not our trade.
      if (entry.err) continue;
      // Without a timestamp the signature cannot be attributed to this
      // attempt — skip it rather than risk matching an older trade.
      if (typeof entry.blockTime !== "number" || entry.blockTime < notBefore) continue;
      const verification = await verifyTransactionWithRetry(
        connection,
        entry.signature,
        {
          expectedSigner: params.walletAddress,
          expected: {
            operation: "swap",
            marketId: params.marketId,
            direction: params.direction,
            amountMicro: params.amountMicro,
            side: params.side,
          },
        },
        {
          attempts: params.verifyAttempts ?? 3,
          delayMs: params.verifyDelayMs ?? 4000,
        },
      );
      if (verification.ok) return entry.signature;
    }
    return null;
  } catch {
    return null;
  }
}
