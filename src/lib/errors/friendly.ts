/**
 * Friendly trade errors — plain-language messages for first-time users.
 *
 * Solana and the pm-AMM program fail with developer text ("Simulation
 * failed… Catch the `SendTransactionError` and call `getLogs()`…"). That text
 * must never reach the UI. Map known failure patterns to a short explanation
 * plus what to do next; fall back to a generic message that never includes
 * the raw error. Keep the raw message in console.warn for debugging.
 */

export const MIN_SOL_FOR_FEES = 0.002;

/** Shown when the wallet has too little SOL to pay a transaction fee. */
export const NO_SOL_MESSAGE =
  "Your wallet has no SOL to pay the transaction fee. Solana charges a tiny SOL fee on every trade, and this demo wallet only holds play mUSDC — the faucet tops up mUSDC, not SOL. Get free devnet SOL for this wallet address, or switch to a pre-funded demo wallet (Trader A, B or C) and try again.";

const SLIPPAGE_MESSAGE =
  "The price moved against you while your trade was being sent, so it stopped to protect you. Nothing was spent — try again with a fresh quote.";

const INSUFFICIENT_MUSDC_MESSAGE =
  "You don't have enough play mUSDC for this trade. Lower the amount, or top up from the faucet and try again.";

const MARKET_ENDED_MESSAGE =
  "This market has ended, so trading is closed. Pick an active market to trade.";

function genericMessage(kind: "trade" | "copy"): string {
  return kind === "copy"
    ? "Something went wrong while sending your copy. Nothing was signed or spent — try again, or refresh the page."
    : "Something went wrong while sending your trade. Nothing was signed or spent — try again, or refresh the page.";
}

/**
 * True when the send error looks like a confirmation/timeout failure — the
 * class of failure where the transaction may have landed even though the
 * caller never got a signature back (Anchor's sendAndConfirm throws and
 * loses the signature when confirmation times out on a slow connection).
 * Callers use this to run the sent-trade recovery check before showing an
 * error; it must NOT be used to claim "nothing was spent", because for
 * these errors that claim is exactly what is unknown.
 */
export function isConfirmationTimeoutError(error: unknown): boolean {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  const msg = raw.toLowerCase();
  return (
    msg.includes("not confirmed") ||
    msg.includes("timed out") ||
    msg.includes("timeout") ||
    msg.includes("confirmation") ||
    msg.includes("blockhash")
  );
}

/**
 * Honest message for a confirmation timeout when the on-chain recovery
 * check found nothing: the trade may or may not have landed, so the user
 * must check before retrying — retrying blindly would buy twice.
 */
export function confirmationTimeoutMessage(kind: "trade" | "copy"): string {
  return kind === "copy"
    ? "Your copy may have gone through — we lost contact while confirming it. Check your portfolio before trying again."
    : "Your trade may have gone through — we lost contact while confirming it. Check your portfolio before trying again.";
}

/**
 * Map a thrown error to a user-facing message. Never returns raw dev text:
 * no "SendTransactionError", no "getLogs()", no "Logs: []", no error codes.
 */
export function friendlyTradeError(error: unknown, kind: "trade" | "copy" = "trade"): string {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  const msg = raw.toLowerCase();

  // Fee payer has no SOL (the common demo-wallet case: 1,000 mUSDC, 0 SOL).
  if (
    msg.includes("may not be used to pay transaction fees") ||
    msg.includes("insufficient funds for fee") ||
    msg.includes("insufficient lamports") ||
    msg.includes("attempt to debit an account but found no record of a prior credit") ||
    msg.includes("insufficient funds for rent")
  ) {
    console.warn("[friendlyTradeError] fee-payer failure:", raw);
    return NO_SOL_MESSAGE;
  }

  // Price moved past the 1% slippage guard (program error 6007).
  if (msg.includes("slippageexceeded") || msg.includes("6007") || msg.includes("slippage")) {
    console.warn("[friendlyTradeError] slippage failure:", raw);
    return SLIPPAGE_MESSAGE;
  }

  // Not enough play money for the amount.
  if (
    msg.includes("insufficient musdc") ||
    msg.includes("insufficient balance") ||
    msg.includes("insufficientfunds")
  ) {
    console.warn("[friendlyTradeError] insufficient-balance failure:", raw);
    return INSUFFICIENT_MUSDC_MESSAGE;
  }

  // Market ended between quote and signing.
  if (msg.includes("resolved or expired") || msg.includes("market is resolved")) {
    console.warn("[friendlyTradeError] market-ended failure:", raw);
    return MARKET_ENDED_MESSAGE;
  }

  console.warn("[friendlyTradeError] unmapped failure:", raw);
  return genericMessage(kind);
}

/**
 * Map a failure to fetch a FRESH quote (re-quote before signing). The market
 * usually ended in the meantime; otherwise ask for a refresh — never show
 * the raw message.
 */
export function friendlyQuoteError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  const msg = raw.toLowerCase();
  if (msg.includes("resolved or expired") || msg.includes("market is resolved")) {
    console.warn("[friendlyQuoteError] market-ended failure:", raw);
    return MARKET_ENDED_MESSAGE;
  }
  console.warn("[friendlyQuoteError] unmapped failure:", raw);
  return "Could not get a fresh price for this market — it may have ended. Refresh the page and try again.";
}
