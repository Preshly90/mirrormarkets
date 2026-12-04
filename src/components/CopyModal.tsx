"use client";

import { useMemo, useState } from "react";
import type { MarketView } from "@/lib/predict/markets";
import type { CopyOpportunity } from "@/hooks/useCopyOpportunities";
import type { CopySettings } from "@/lib/copy/engine";
import { evaluateCopy } from "@/lib/copy/engine";
import { validateCopyExecution } from "@/lib/copy/validation";
import { buyDirection, micro } from "@/lib/predict/units";
import { getTradeQuote, isQuoteStale, type TradeQuote } from "@/lib/predict/quotes";
import { useWallet } from "@/components/WalletProvider";
import { getSiwsToken } from "@/hooks/useAuth";
import { getConnection } from "@/lib/solana/connection";
import { verifyTransactionWithRetry } from "@/lib/predict/verify";
import { recoverSentTrade } from "@/lib/predict/recover-sent-trade";
import { formatHumanUsdc, formatMusdc, formatPrice, shortAddress } from "@/lib/utils/format";
import {
  confirmationTimeoutMessage,
  friendlyQuoteError,
  friendlyTradeError,
  isConfirmationTimeoutError,
  MIN_SOL_FOR_FEES,
  NO_SOL_MESSAGE,
} from "@/lib/errors/friendly";
import { TxLink } from "@/components/TxLink";
import { Disclaimer } from "@/components/Disclaimer";

/**
 * CopyModal — manual copy approval flow.
 *
 * - Proposed amount comes from evaluateCopy (min(leader × ratio, max/trade,
 *   remaining exposure)).
 * - A FRESH quote is fetched at review time — never the leader's quote.
 * - The follower signs their OWN wallet tx; funds never move between wallets.
 * - Rejects over-limit / over-balance / expired / already-executed copies.
 * - After confirmation: POSTs to /api/trades/record and /api/copy/execute.
 *   The "confirmed" panel only appears once /api/copy/execute has flipped
 *   the copy event to executed. A failed execute shows an honest
 *   "record still pending" panel with a retry instead of a false success
 *   (the demo video's first execute call left the event pending while the
 *   modal already said confirmed, because "done" was set before the POSTs
 *   and their result was discarded).
 */
export function CopyModal({
  open,
  onClose,
  opportunity,
  market,
  settings,
  currentExposureMicro,
  onExecuted,
}: {
  open: boolean;
  onClose: () => void;
  opportunity: CopyOpportunity;
  market: MarketView | null;
  settings: CopySettings;
  currentExposureMicro: number;
  onExecuted?: () => void;
}) {
  const { client, publicKey, balances, refresh } = useWallet();
  const [phase, setPhase] = useState<
    "review" | "signing" | "verifying" | "confirming" | "record-pending" | "done"
  >("review");
  const [error, setError] = useState<string | null>(null);
  const [signature, setSignature] = useState<string | null>(null);
  const [executedQuote, setExecutedQuote] = useState<TradeQuote | null>(null);
  // Server error from /api/copy/execute when the swap landed on-chain but
  // the copy event is still pending; shown with a retry in that panel.
  const [executeError, setExecuteError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);

  const evaluation = useMemo(
    () =>
      evaluateCopy(settings, {
        leaderAmountMicro: opportunity.leaderAmountMicro,
        leaderSide: opportunity.side,
        marketCategory: market?.category ?? "Other",
        marketStatus: market?.status ?? "expired",
        followerBalanceMicro: Math.floor((balances?.usdc ?? 0) * 1_000_000),
        currentExposureMicro,
      }),
    [settings, opportunity, market, balances, currentExposureMicro],
  );

  // Fresh quote at review time, from the follower's proposed amount.
  const quote = useMemo(() => {
    if (!market || market.status !== "active" || !evaluation.eligible) return null;
    try {
      return getTradeQuote(
        market.account,
        buyDirection(opportunity.side),
        micro(evaluation.proposedAmountMicro),
      );
    } catch {
      return null;
    }
  }, [market, opportunity.side, evaluation]);

  const validation = useMemo(
    () =>
      validateCopyExecution({
        marketStatus: market?.status ?? "expired",
        proposedAmountMicro: micro(evaluation.proposedAmountMicro),
        minTradeMicro: settings.minTradeMicro,
        followerBalanceMicro: Math.floor((balances?.usdc ?? 0) * 1_000_000),
        remainingExposureMicro: Math.max(settings.maxExposureMicro - currentExposureMicro, 0),
        quoteFresh: quote ? !isQuoteStale(quote) : false,
        alreadyExecuted: false,
        copyEnabled: settings.enabled,
      }),
    [market, evaluation, settings, balances, currentExposureMicro, quote],
  );

  if (!open) return null;

  // Shared by the confirmed panel and the record-pending panel: the
  // on-chain facts of the follower's swap (same in both states).
  const tradeSummary =
    signature && executedQuote ? (
      <dl className="mt-2 space-y-1 text-sm">
        <div className="flex justify-between gap-4">
          <dt className="text-slate-400">Copied</dt>
          <dd className="tabular font-semibold text-slate-100">
            {formatMusdc(executedQuote.outMicro)} {opportunity.side.toUpperCase()} tokens
          </dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-slate-400">Paid</dt>
          <dd className="tabular text-slate-200">{formatMusdc(executedQuote.amountInMicro)}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-slate-400">Transaction (yours)</dt>
          <dd>
            <TxLink signature={signature} />
          </dd>
        </div>
      </dl>
    ) : null;

  async function postJson(
    path: string,
    body: Record<string, unknown>,
  ): Promise<{ ok: boolean; error?: string }> {
    try {
      // Write endpoints require a SIWS session (Finding 3): send the
      // stored session token for this wallet when one exists. Without it
      // the server returns 401 and the on-chain trade is still the proof.
      const token = getSiwsToken(publicKey?.toBase58() ?? null);
      const res = await fetch(path, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(body),
      });
      if (res.ok) return { ok: true };
      let error: string | undefined;
      try {
        const data = (await res.json()) as { error?: unknown };
        if (typeof data.error === "string") error = data.error;
      } catch {
        // Non-JSON error body — fall through to the status message.
      }
      return { ok: false, error: error ?? `Server returned ${res.status}.` };
    } catch {
      return { ok: false, error: "Network error reaching the server." };
    }
  }

  async function completeCopy(sig: string, fresh: TradeQuote) {
    setSignature(sig);
    setExecutedQuote(fresh);
    // The confirmed panel only renders once /api/copy/execute has flipped
    // the event to executed (see the "done" phase below). Until then the
    // modal shows "confirming" — a failed execute must never look like a
    // confirmed copy.
    setPhase("confirming");
    setExecuteError(null);
    await postJson("/api/trades/record", {
      signature: sig,
      walletAddress: publicKey?.toBase58(),
      marketId: market?.marketId,
      side: opportunity.side,
      direction: fresh.direction,
      amountMicro: fresh.amountInMicro,
      expectedOutMicro: fresh.outMicro,
      feeMicro: fresh.feeMicro,
      priceBps: Math.round(fresh.avgPrice * 10_000),
      isCopy: true,
      leaderTradeId: opportunity.leaderTradeId,
    });
    const executed = await postJson("/api/copy/execute", {
      copyEventId: opportunity.id,
      followerSignature: sig,
      executedAmountMicro: fresh.amountInMicro,
    });
    if (executed.ok) {
      setPhase("done");
      await refresh();
      onExecuted?.();
      return;
    }
    // The swap itself landed on-chain (verified above), but the copy event
    // is still pending — show that honestly, with a retry that re-posts
    // only /api/copy/execute (idempotent: the trade is already recorded).
    setExecuteError(executed.error ?? "The copy recording endpoint did not accept it.");
    setPhase("record-pending");
    await refresh();
  }

  async function retryExecute() {
    if (!signature || !executedQuote) return;
    setRetrying(true);
    setExecuteError(null);
    const executed = await postJson("/api/copy/execute", {
      copyEventId: opportunity.id,
      followerSignature: signature,
      executedAmountMicro: executedQuote.amountInMicro,
    });
    setRetrying(false);
    if (executed.ok) {
      setPhase("done");
      await refresh();
      onExecuted?.();
      return;
    }
    setExecuteError(executed.error ?? "The copy recording endpoint did not accept the retry.");
  }

  async function execute() {
    setError(null);
    setExecuteError(null);
    if (!client || !publicKey) {
      setError("No wallet connected.");
      return;
    }
    if (!market || market.status !== "active") {
      setError("This market is no longer active — the copy cannot execute.");
      return;
    }
    if (!validation.ok) {
      setError(validation.failures.join(" "));
      return;
    }
    // Pre-flight: every Solana trade needs a little SOL for the network fee.
    // A wallet with play mUSDC but 0 SOL would fail in simulation with dev
    // jargon — stop here with a plain message instead. Balances is null
    // until loaded; then the swap's friendly error covers the failure.
    if (balances && balances.sol < MIN_SOL_FOR_FEES) {
      setError(NO_SOL_MESSAGE);
      return;
    }
    // Fresh quote immediately before signing (never the leader's quote).
    let fresh: TradeQuote;
    try {
      fresh = getTradeQuote(
        market.account,
        buyDirection(opportunity.side),
        micro(evaluation.proposedAmountMicro),
      );
    } catch (e) {
      setError(friendlyQuoteError(e));
      return;
    }
    setPhase("signing");
    // Attempt start (minus clock margin): recovery only matches a
    // transaction that landed during THIS attempt, never an older copy.
    const attemptStartedAtSecs = Math.floor(Date.now() / 1000) - 10;
    try {
      // Follower's own client, follower's own wallet, RAW micro-units.
      const sig = await client.send.swap(
        market.pda,
        fresh.direction,
        fresh.amountInMicro,
        fresh.minOutMicro,
      );
      setPhase("verifying");
      // Retry the verify: slow RPC indexing can miss a transaction that
      // has in fact landed. A definitive failure still fails fast.
      const verification = await verifyTransactionWithRetry(getConnection(), sig, {
        expectedSigner: publicKey.toBase58(),
      });
      if (!verification.ok) {
        setError(`Copy sent (${sig}) but verification failed: ${verification.error}`);
        setPhase("review");
        return;
      }
      await completeCopy(sig, fresh);
    } catch (e) {
      if (isConfirmationTimeoutError(e)) {
        // The send may have landed and the confirmation was simply lost
        // (slow connection): re-check on-chain before declaring failure.
        setPhase("verifying");
        const recovered = await recoverSentTrade(getConnection(), {
          walletAddress: publicKey.toBase58(),
          marketId: market.marketId,
          direction: fresh.direction,
          amountMicro: fresh.amountInMicro,
          side: opportunity.side,
          notBeforeSecs: attemptStartedAtSecs,
        });
        if (recovered) {
          await completeCopy(recovered, fresh);
          return;
        }
        setError(confirmationTimeoutMessage("copy"));
        setPhase("review");
        return;
      }
      setError(friendlyTradeError(e, "copy"));
      setPhase("review");
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-4 sm:items-center">
      <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-slate-500/30 bg-[#0B1220] p-5 sm:p-6">
        <div className="flex items-start justify-between gap-3">
          <h2 className="text-lg font-semibold text-slate-100">Copy this trade</h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-500/30 px-2 py-1.5 text-sm text-slate-300 hover:text-white"
          >
            ✕
          </button>
        </div>

        {phase === "done" && signature && executedQuote ? (
          <div className="mt-4 rounded-xl border border-green-400/40 bg-green-400/5 p-4">
            <p className="font-semibold text-green-300">Copy confirmed on-chain ✓</p>
            {tradeSummary}
            <button
              type="button"
              onClick={onClose}
              className="mt-4 min-h-[44px] rounded-lg bg-green-500 px-4 py-2.5 font-semibold text-white hover:bg-green-600"
            >
              Done
            </button>
          </div>
        ) : phase === "record-pending" && signature && executedQuote ? (
          <div className="mt-4 rounded-xl border border-amber-400/40 bg-amber-400/5 p-4">
            <p className="font-semibold text-amber-300">Copy sent on-chain — record still pending</p>
            <p className="mt-2 text-sm leading-relaxed text-slate-200">
              Your swap landed on-chain, but the copy event is still pending — the server
              did not confirm the copy record yet. Your funds are not at risk: retry the
              recording, or close and retry later from the leader&apos;s positions.
            </p>
            {tradeSummary}
            {executeError ? (
              <p className="mt-2 text-xs leading-relaxed text-red-300">{executeError}</p>
            ) : null}
            <div className="mt-4 flex gap-2">
              <button
                type="button"
                disabled={retrying}
                onClick={() => void retryExecute()}
                className="min-h-[44px] rounded-lg bg-green-500 px-4 py-2.5 font-semibold text-white disabled:opacity-50 hover:bg-green-600"
              >
                {retrying ? "Retrying…" : "Retry recording"}
              </button>
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-slate-500/30 px-4 py-2.5 text-slate-200"
              >
                Close
              </button>
            </div>
          </div>
        ) : phase === "confirming" ? (
          <div className="mt-4 rounded-xl border border-slate-500/20 bg-[#0A1128] p-4">
            <p className="font-semibold text-slate-100">Confirming your copy…</p>
            <p className="mt-2 text-sm leading-relaxed text-slate-400">
              Your swap is confirmed on-chain. Recording the copy now — this usually takes a
              few seconds.
            </p>
          </div>
        ) : (
          <>
            <dl className="mt-4 space-y-1.5 text-sm">
              <div className="flex justify-between gap-4">
                <dt className="text-slate-400">Leader</dt>
                <dd className="font-mono text-slate-200">
                  {opportunity.leaderUsername ?? shortAddress(opportunity.leaderWallet)}
                </dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-slate-400">Market</dt>
                <dd className="text-right font-semibold text-slate-100">
                  {market?.name ?? opportunity.marketName}
                </dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-slate-400">Leader bought</dt>
                <dd className="tabular text-slate-200">
                  {formatMusdc(opportunity.leaderAmountMicro)} {opportunity.side.toUpperCase()}
                </dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-slate-400">Your copy size</dt>
                <dd className="tabular font-semibold text-slate-100">
                  {formatMusdc(evaluation.proposedAmountMicro)} (
                  {Math.round((settings.copyRatioBps / 10000) * 100)}% of leader, capped at{" "}
                  {formatMusdc(settings.maxPerTradeMicro)})
                </dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-slate-400">Your balance</dt>
                <dd className="tabular text-slate-200">
                  {balances ? formatHumanUsdc(balances.usdc) : "—"}
                </dd>
              </div>
            </dl>

            {balances && balances.sol < MIN_SOL_FOR_FEES ? (
              <p className="mt-3 rounded-lg border border-amber-400/30 bg-amber-400/5 px-3 py-2.5 text-xs leading-relaxed text-amber-200">
                Your wallet has {balances.sol.toFixed(4)} SOL — every trade needs a little SOL
                for the network fee, and this wallet only holds play mUSDC. Get free devnet SOL
                for this wallet, or switch to a pre-funded demo wallet (Trader A, B or C).
              </p>
            ) : null}

            {!evaluation.eligible ? (
              <div className="mt-4 rounded-lg border border-red-400/30 bg-red-400/5 px-3 py-2.5 text-sm leading-relaxed text-red-200">
                <p className="font-semibold">This copy is not eligible:</p>
                <ul className="mt-1 list-disc pl-5">
                  {evaluation.reasons.map((r) => (
                    <li key={r}>{r}</li>
                  ))}
                </ul>
              </div>
            ) : quote ? (
              <dl className="mt-4 space-y-1.5 rounded-xl border border-slate-500/20 bg-[#0A1128] px-4 py-3.5 text-sm">
                <div className="flex justify-between gap-4">
                  <dt className="text-slate-400">You receive (est., fresh quote)</dt>
                  <dd className="tabular font-semibold text-slate-100">
                    {formatMusdc(quote.outMicro)} {opportunity.side.toUpperCase()}
                  </dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="text-slate-400">PREDICT fee (2% on the USDC leg)</dt>
                  <dd className="tabular text-slate-200">{formatMusdc(quote.feeMicro)}</dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="text-slate-400">Avg. price</dt>
                  <dd className="tabular text-slate-200">{formatPrice(quote.avgPrice)}</dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="text-slate-400">Slippage tolerance</dt>
                  <dd className="tabular text-slate-200">
                    1% (min. out {formatMusdc(quote.minOutMicro)})
                  </dd>
                </div>
              </dl>
            ) : (
              <p className="mt-4 rounded-lg border border-amber-400/30 bg-amber-400/5 px-3 py-2.5 text-sm text-amber-200">
                Could not fetch a fresh quote — the market may have expired or resolved.
              </p>
            )}

            {!validation.ok && evaluation.eligible ? (
              <p className="mt-3 text-sm leading-relaxed text-red-300">
                {validation.failures.join(" ")}
              </p>
            ) : null}

            <Disclaimer dismissible className="mt-4" />

            <p className="mt-3 text-xs leading-relaxed text-slate-500">
              Manual approval only: this copy executes only when you sign it, from your own
              wallet. No funds move between wallets and nothing is copied automatically.
            </p>

            <div className="mt-4 flex gap-2">
              <button
                type="button"
                disabled={
                  !evaluation.eligible || !quote || !validation.ok || phase !== "review"
                }
                onClick={() => void execute()}
                className="rounded-lg bg-green-500 px-4 py-2.5 font-semibold text-white disabled:opacity-50 hover:bg-green-600"
              >
                {phase === "signing"
                  ? "Waiting for your signature…"
                  : phase === "verifying"
                    ? "Verifying on-chain…"
                    : "Sign & copy trade"}
              </button>
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-slate-500/30 px-4 py-2.5 text-slate-200"
              >
                Reject
              </button>
            </div>

            {error ? (
              <p className="mt-3 rounded-lg border border-red-400/30 bg-red-400/5 px-3 py-2.5 text-sm leading-relaxed text-red-200">
                {error}
              </p>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
