/**
 * Manual mUSDC claim for connected external wallets.
 *
 * A connected Phantom / Solflare / Backpack wallet has no faucet top-up on
 * connect — the user taps "Claim mUSDC" in the WalletBar and this runs the
 * same public faucet call the burner auto-fund uses (`fundBurner`:
 * 1,000 mUSDC, 1 claim per wallet per hour, 0 SOL). Nothing here ever
 * auto-claims: no effect calls `runExternalClaim`, only the button's tap
 * handler does. Burners never reach this path — they keep their auto-fund
 * on setup, unchanged.
 *
 * The button's UI state machine lives here too (as a reducer) so it can be
 * tested without rendering React.
 */
import type { Connection, PublicKey } from "@solana/web3.js";
import type { FundResult } from "@/lib/predict/burner";

/** UI state machine for the Claim mUSDC button in WalletBar. */
export type ClaimUiState =
  | { phase: "idle" }
  | { phase: "claiming" }
  | { phase: "success"; signature: string }
  | { phase: "failure"; reason: string; retryAfterSecs?: number };

export type ClaimUiAction =
  | { type: "start" }
  | { type: "success"; signature: string }
  | { type: "failure"; reason: string; retryAfterSecs?: number }
  | { type: "reset" };

export function claimUiReducer(state: ClaimUiState, action: ClaimUiAction): ClaimUiState {
  switch (action.type) {
    case "start":
      // Double-tap guard: a second start while claiming is a no-op.
      return state.phase === "claiming" ? state : { phase: "claiming" };
    case "success":
      // Only a claim in flight can resolve; stray results are ignored.
      return state.phase === "claiming" ? { phase: "success", signature: action.signature } : state;
    case "failure":
      return state.phase === "claiming"
        ? { phase: "failure", reason: action.reason, retryAfterSecs: action.retryAfterSecs }
        : state;
    case "reset":
      return { phase: "idle" };
  }
}

/**
 * Render a faucet retry delay as minutes, e.g. "try again in ~60 min".
 * Null when there is no delay to show.
 */
export function formatRetryAfter(retryAfterSecs?: number): string | null {
  if (!retryAfterSecs || retryAfterSecs <= 0) return null;
  const mins = Math.max(1, Math.ceil(retryAfterSecs / 60));
  return `try again in ~${mins} min`;
}

/** Plain-words failure line for the WalletBar note, retry delay included. */
export function formatClaimFailure(reason: string, retryAfterSecs?: number): string {
  const retry = formatRetryAfter(retryAfterSecs);
  return retry ? `${reason} — ${retry}.` : reason;
}

export interface ExternalClaimDeps {
  /** True only while an adapter wallet is the active signer. */
  isExternal: boolean;
  publicKey: PublicKey | null;
  connection: Connection;
  /** The faucet call — `fundBurner` in production, injectable in tests. */
  claim: (connection: Connection, owner: PublicKey) => Promise<FundResult>;
  /** Re-read balances from chain after a successful claim. */
  refreshBalances: () => Promise<void>;
  /** Shared in-flight flag; a second call while one runs is refused. */
  inFlight: { current: boolean };
}

/**
 * One manual faucet claim for a connected external wallet. On success the
 * balances are refreshed from chain before resolving, so the WalletBar
 * shows the new 1,000 mUSDC immediately. Never throws — refusals come back
 * as `{ funded: false, reason }`, same as `fundBurner`.
 */
export async function runExternalClaim(deps: ExternalClaimDeps): Promise<FundResult> {
  const { isExternal, publicKey, connection, claim, refreshBalances, inFlight } = deps;
  if (!isExternal || !publicKey) {
    return {
      funded: false,
      reason:
        "Claim is only available for a connected wallet — demo wallets are topped up automatically.",
    };
  }
  if (inFlight.current) {
    return {
      funded: false,
      reason: "A claim is already in progress — please wait for it to finish.",
    };
  }
  inFlight.current = true;
  try {
    const result = await claim(connection, publicKey);
    if (result.funded) {
      await refreshBalances();
    }
    return result;
  } finally {
    inFlight.current = false;
  }
}
