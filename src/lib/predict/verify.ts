/**
 * On-chain transaction verification. The server never records a trade on a
 * frontend claim alone: it fetches the transaction and confirms it succeeded
 * and invoked the pm-AMM program. Used by /api/trades/record and by the QA
 * scripts. A signature that does not verify is never recorded.
 */
import type { Connection } from "@solana/web3.js";
import { PROGRAM_ID } from "./constants";

export interface TxVerification {
  ok: boolean;
  slot?: number;
  error?: string;
}

/**
 * Verify a swap/claim transaction on devnet.
 * Checks: the transaction exists, is confirmed, has no error (meta.err null),
 * and invokes the pm-AMM program. Optionally also checks the signer.
 */
export async function verifyTransaction(
  connection: Connection,
  signature: string,
  opts: { expectedSigner?: string } = {},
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
  return { ok: true, slot: tx.slot };
}
