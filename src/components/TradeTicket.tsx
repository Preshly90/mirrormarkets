"use client";

import { useMemo, useState } from "react";
import type { MarketView } from "@/lib/predict/markets";
import { buyDirection, human, micro, toHuman, toMicro } from "@/lib/predict/units";
import { getTradeQuote, isQuoteStale, type TradeQuote } from "@/lib/predict/quotes";
import { useWallet } from "@/components/WalletProvider";
import { useBalances } from "@/hooks/useBalances";
import { getSiwsToken } from "@/hooks/useAuth";
import { getConnection } from "@/lib/solana/connection";
import { verifyTransactionWithRetry } from "@/lib/predict/verify";
import { recoverSentTrade } from "@/lib/predict/recover-sent-trade";
import { formatHumanUsdc, formatMusdc, formatPrice } from "@/lib/utils/format";
import {
  confirmationTimeoutMessage,
  friendlyQuoteError,
  friendlyTradeError,
  isConfirmationTimeoutError,
  MIN_SOL_FOR_FEES,
  NO_SOL_MESSAGE,
} from "@/lib/errors/friendly";
import { TxLink } from "@/components/TxLink";
import { cn } from "@/lib/utils/cn";

type Phase = "idle" | "review" | "signing" | "verifying" | "done";

/**
 * TradeTicket — YES/NO buy ticket.
 *
 * HARD CONSTRAINTS enforced here:
 * - Units: `send.swap` receives RAW micro-units (amountMicro, minOutMicro).
 *   The amount the user types is human mUSDC and is converted only via units.ts.
 * - Quotes: every quote comes from getTradeQuote (official quoteSwap/minOutput).
 *   A fresh quote is fetched immediately before signing; a quote older than
 *   30s is stale and blocks signing.
 * - The 2% PREDICT fee on the USDC leg is shown explicitly.
 */
export function TradeTicket({ market }: { market: MarketView }) {
  const { client, publicKey, refresh: refreshWallet } = useWallet();
  const balances = useBalances(publicKey, {
    yesMint: market.account.yesMint,
    noMint: market.account.noMint,
  });
  const [side, setSide] = useState<"yes" | "no">("yes");
  const [amountInput, setAmountInput] = useState("5");
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [signature, setSignature] = useState<string | null>(null);
  const [recordNote, setRecordNote] = useState<string | null>(null);
  const [executedQuote, setExecutedQuote] = useState<TradeQuote | null>(null);

  const amountHuman = useMemo(() => {
    const n = Number(amountInput);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }, [amountInput]);
  const amountMicro = useMemo(
    () => (amountHuman > 0 ? toMicro(human(amountHuman)) : micro(0)),
    [amountHuman],
  );

  // Live quote from the fresh market account (pure, synchronous, official math).
  const quote = useMemo(() => {
    if (amountHuman <= 0 || market.status !== "active") return null;
    try {
      return getTradeQuote(market.account, buyDirection(side), amountMicro);
    } catch {
      return null;
    }
  }, [market, side, amountMicro, amountHuman]);

  const quoteError =
    amountHuman > 0 && market.status === "active" && !quote
      ? "Could not price this trade right now — the market may have expired or resolved. Refresh the page and try again."
      : null;
  const balanceMicro = Math.floor(balances.usdc * 1_000_000);
  const insufficient = amountMicro > balanceMicro;
  // Inside the review branch TS narrows `phase` to "review", so keep the
  // busy test in a separate boolean for the disabled props there.
  const busy = phase === "signing" || phase === "verifying";

  async function recordTrade(sig: string, q: TradeQuote) {
    // Best-effort: the server verifies the tx on-chain before recording.
    // A missing/unready API must never hide a confirmed on-chain trade.
    // The endpoint requires a SIWS session (Finding 3): send the stored
    // session token for this wallet when one exists.
    // A single failed POST used to lose the trade from the Portfolio index
    // silently (no retry, no recovery): retry once on a transient failure
    // (network error or 5xx — a 4xx is a request/session problem a retry
    // cannot fix), and on a persistent failure point at Portfolio's
    // "Sync missing trades from chain", which re-records it from the chain.
    const token = getSiwsToken(publicKey?.toBase58() ?? null);
    const body = JSON.stringify({
      signature: sig,
      walletAddress: publicKey?.toBase58(),
      marketId: market.marketId,
      side,
      direction: q.direction,
      amountMicro: q.amountInMicro,
      expectedOutMicro: q.outMicro,
      feeMicro: q.feeMicro,
      priceBps: Math.round(q.avgPrice * 10_000),
      isCopy: false,
    });
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch("/api/trades/record", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(token ? { authorization: `Bearer ${token}` } : {}),
          },
          body,
        });
        if (res.ok) return;
        if (res.status >= 400 && res.status < 500) break;
      } catch {
        // Network error: fall through to the retry below.
      }
      if (attempt === 0) {
        await new Promise((resolve) => setTimeout(resolve, 3000));
      }
    }
    setRecordNote(
      "Trade confirmed on-chain, but it was not recorded in your Portfolio yet. Open Portfolio → “Sync missing trades from chain” to record it from the chain — the Solscan link above is the proof.",
    );
  }

  async function completeTrade(sig: string, q: TradeQuote) {
    setSignature(sig);
    setExecutedQuote(q);
    setPhase("done");
    await recordTrade(sig, q);
    await refreshWallet();
    await balances.refresh();
  }

  async function execute() {
    setError(null);
    setRecordNote(null);
    if (!client || !publicKey) {
      setError("No wallet connected. Connect a wallet above to trade.");
      return;
    }
    if (market.status !== "active") {
      setError(`This market is ${market.status} — trading is closed.`);
      return;
    }
    if (amountHuman <= 0) {
      setError("Enter an amount greater than 0 mUSDC.");
      return;
    }
    if (insufficient) {
      setError(
        `Insufficient mUSDC balance (${formatHumanUsdc(balances.usdc)} available). Top up via the PREDICT faucet or switch wallets.`,
      );
      return;
    }
    // Pre-flight: every Solana trade needs a little SOL for the network fee.
    // A wallet with play mUSDC but 0 SOL (the usual demo-wallet state) would
    // fail in simulation with dev jargon — stop here with a plain message
    // instead. Only enforce once balances have actually loaded.
    if (!balances.loading && balances.error === null && balances.sol < MIN_SOL_FOR_FEES) {
      setError(NO_SOL_MESSAGE);
      return;
    }
    // FRESH quote at signing time — never sign on a stale quote.
    let fresh: TradeQuote;
    try {
      fresh = getTradeQuote(market.account, buyDirection(side), amountMicro);
    } catch (e) {
      setError(friendlyQuoteError(e));
      return;
    }
    if (quote && isQuoteStale(quote)) {
      // The displayed quote was stale; the fresh one above replaces it.
      setExecutedQuote(fresh);
    }
    setPhase("signing");
    // Attempt start (minus clock margin): recovery only matches a
    // transaction that landed during THIS attempt, never an older trade.
    const attemptStartedAtSecs = Math.floor(Date.now() / 1000) - 10;
    try {
      // RAW micro-units only: send.swap takes (market, direction, amountInMicro, minOutputMicro).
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
        setError(`Transaction sent (${sig}) but verification failed: ${verification.error}`);
        setPhase("idle");
        return;
      }
      await completeTrade(sig, fresh);
    } catch (e) {
      if (isConfirmationTimeoutError(e)) {
        // The send may have landed and the confirmation was simply lost
        // (slow connection): re-check on-chain before declaring failure.
        // sendAndConfirm throws without returning a signature, so the
        // recovery helper finds the transaction by the wallet's recent
        // signatures instead.
        setPhase("verifying");
        const recovered = await recoverSentTrade(getConnection(), {
          walletAddress: publicKey.toBase58(),
          marketId: market.marketId,
          direction: fresh.direction,
          amountMicro: fresh.amountInMicro,
          side,
          notBeforeSecs: attemptStartedAtSecs,
        });
        if (recovered) {
          await completeTrade(recovered, fresh);
          return;
        }
        setError(confirmationTimeoutMessage("trade"));
        setPhase("idle");
        return;
      }
      setError(friendlyTradeError(e, "trade"));
      setPhase("idle");
    }
  }

  if (market.status !== "active") {
    return (
      <div className="rounded-2xl border border-slate-500/20 bg-[#0B1220] p-5 sm:p-6">
        <h2 className="text-lg font-semibold tracking-tight text-slate-100">Trade</h2>
        <p className="mt-2 text-sm leading-relaxed text-slate-400">
          This market is <span className="font-semibold text-slate-200">{market.status}</span>,
          so trading is closed.
          {market.status === "resolved" && market.account.winningSide
            ? ` It resolved ${market.account.winningSide === 1 ? "YES" : "NO"}.`
            : ""}
        </p>
      </div>
    );
  }

  if (phase === "done" && signature && executedQuote) {
    return (
      <div className="rounded-2xl border border-green-400/40 bg-green-400/5 p-5 sm:p-6">
        <div className="flex items-center gap-3">
          <span aria-hidden className="mm-check-pop flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-green-400/50 bg-green-400/15">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" className="text-green-300">
              <path
                d="M7 12.5l2.5 2.5L17 8"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="mm-check-draw"
              />
            </svg>
          </span>
          <h2 className="text-lg font-semibold text-green-300">Trade confirmed on-chain ✓</h2>
        </div>
        <dl className="mt-3 space-y-1 text-sm">
          <div className="flex justify-between gap-4">
            <dt className="text-slate-400">Bought</dt>
            <dd className="tabular font-semibold text-slate-100">
              {formatMusdc(executedQuote.outMicro)} {side.toUpperCase()} tokens
            </dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-slate-400">Paid</dt>
            <dd className="tabular font-semibold text-slate-100">
              {formatMusdc(executedQuote.amountInMicro)}
            </dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-slate-400">Fee (2%)</dt>
            <dd className="tabular text-slate-200">{formatMusdc(executedQuote.feeMicro)}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-slate-400">Transaction</dt>
            <dd>
              <TxLink signature={signature} />
            </dd>
          </div>
        </dl>
        {recordNote ? <p className="mt-3 text-xs leading-relaxed text-amber-300">{recordNote}</p> : null}
        <button
          type="button"
          onClick={() => {
            setPhase("idle");
            setSignature(null);
            setExecutedQuote(null);
            setAmountInput("5");
          }}
          className="mt-4 rounded-lg border border-slate-500/30 px-3 py-2 text-sm text-slate-200 transition-all duration-150 hover:border-green-400/50 hover:text-green-300 active:scale-95"
        >
          Trade again
        </button>
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-slate-500/20 bg-[#0B1220] p-5 sm:p-6">
      <h2 className="text-lg font-semibold tracking-tight text-slate-100">Trade</h2>

      <div className="mt-4 grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => setSide("yes")}
          className={cn(
            "rounded-xl border px-4 py-3.5 text-left transition-all duration-150 active:scale-[0.98]",
            side === "yes"
              ? "border-green-400 bg-green-400/15 text-green-300"
              : "border-slate-500/30 text-slate-300 hover:border-green-400/50",
          )}
        >
          <span className="block font-semibold">Buy YES</span>
          <span className="tabular mt-0.5 block text-lg font-bold opacity-90">{formatPrice(market.yesPrice)}</span>
        </button>
        <button
          type="button"
          onClick={() => setSide("no")}
          className={cn(
            "rounded-xl border px-4 py-3.5 text-left transition-all duration-150 active:scale-[0.98]",
            side === "no"
              ? "border-red-400 bg-red-400/15 text-red-300"
              : "border-slate-500/30 text-slate-300 hover:border-red-400/50",
          )}
        >
          <span className="block font-semibold">Buy NO</span>
          <span className="tabular mt-0.5 block text-lg font-bold opacity-90">{formatPrice(1 - market.yesPrice)}</span>
        </button>
      </div>
      <p className="mt-2 text-xs leading-relaxed text-slate-500">
        1 YES token pays 1 mUSDC if YES wins, and 0 if NO wins. 1 NO token is the reverse.
      </p>

      <label htmlFor="trade-amount" className="mt-4 block text-sm text-slate-400">
        Amount (mUSDC)
      </label>
      <div className="mt-1 flex items-center gap-2">
        <input
          id="trade-amount"
          inputMode="decimal"
          type="number"
          min="0"
          step="0.1"
          value={amountInput}
          onChange={(e) => setAmountInput(e.target.value)}
          className="w-full rounded-lg border border-slate-500/30 bg-[#151D32] px-3 py-2.5 text-slate-100"
        />
        <button
          type="button"
          onClick={() => setAmountInput(String(Math.floor(balances.usdc * 100) / 100))}
          className="shrink-0 rounded-lg border border-slate-500/30 px-3 py-2.5 text-xs text-slate-200 transition-all duration-150 hover:border-green-400/50 active:scale-95"
        >
          MAX
        </button>
      </div>
      <p className="mt-1 text-xs text-slate-500">
        Balance: <span className="tabular text-slate-300">{formatHumanUsdc(balances.usdc)}</span>
        {" · "}You hold{" "}
        <span className="tabular text-slate-300">
          {formatMusdc(balances.yes)} YES / {formatMusdc(balances.no)} NO
        </span>{" "}
        in this market.
      </p>
      {!balances.loading && balances.error === null && balances.sol < MIN_SOL_FOR_FEES ? (
        <p className="mt-2 rounded-lg border border-amber-400/30 bg-amber-400/5 px-3 py-2.5 text-xs leading-relaxed text-amber-200">
          Your wallet has {balances.sol.toFixed(4)} SOL — every trade needs a little SOL for the
          network fee, and this wallet only holds play mUSDC. Get free devnet SOL for this
          wallet, or switch to a pre-funded demo wallet (Trader A, B or C).
        </p>
      ) : null}

      {quoteError ? (
        <p className="mt-3 rounded-lg border border-amber-400/30 bg-amber-400/5 px-3 py-2.5 text-sm text-amber-200">
          {quoteError}
        </p>
      ) : quote ? (
        <>
          <dl className="mt-4 space-y-1.5 rounded-xl border border-slate-500/20 bg-[#0A1128] px-4 py-3.5 text-sm">
            <div className="flex justify-between gap-4">
              <dt className="text-slate-400">You receive (est.)</dt>
              <dd className="tabular font-semibold text-slate-100">
                {formatMusdc(quote.outMicro)} {side.toUpperCase()}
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
              <dd className="tabular text-slate-200">1% (min. out {formatMusdc(quote.minOutMicro)})</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-slate-400">Quote age</dt>
              <dd className="tabular text-slate-200">
                {Math.max(0, Math.floor(Date.now() / 1000) - quote.quotedAtSecs)}s — re-quoted
                fresh before signing
              </dd>
            </div>
          </dl>
          <p className="mt-2 text-xs leading-relaxed text-slate-500">
            The 2% fee goes to the market — half to the protocol, half to the market creator.
            Slippage is the most the price can move against you before the trade stops.
          </p>
        </>
      ) : null}

      {insufficient && amountHuman > 0 ? (
        <p className="mt-3 text-sm text-red-300">
          Insufficient mUSDC balance for this amount.
        </p>
      ) : null}

      {phase !== "idle" ? (
        <div className="mt-4 rounded-lg border border-green-400/30 bg-green-400/5 px-4 py-3 text-sm leading-relaxed text-slate-200">
          <p className="font-semibold text-green-300">Review — sign with your own wallet</p>
          <p className="mt-1">
            Buy <span className="font-semibold">{formatMusdc(quote?.outMicro ?? 0)} {side.toUpperCase()}</span>{" "}
            for <span className="font-semibold">{formatMusdc(amountMicro)}</span> on{" "}
            <span className="font-semibold">{market.name}</span>. A fresh quote is fetched
            at signing; the trade executes from your active wallet only.
          </p>
          <div className="mt-3 flex gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void execute()}
              className="rounded-lg bg-green-500 px-4 py-2.5 font-semibold text-white transition-all duration-150 disabled:opacity-50 hover:bg-green-600 active:scale-95"
            >
              {phase === "signing" || phase === "verifying" ? (
                <span className="inline-flex items-center gap-2">
                  <span aria-hidden className="h-2 w-2 rounded-full bg-white/90 animate-pulse motion-reduce:animate-none" />
                  {phase === "signing" ? "Waiting for signature…" : "Verifying on-chain…"}
                </span>
              ) : (
                "Sign & swap"
              )}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setPhase("idle")}
              className="rounded-lg border border-slate-500/30 px-4 py-2.5 text-slate-200 transition-all duration-150 disabled:opacity-50 active:scale-95"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          disabled={!quote || insufficient || busy}
          onClick={() => setPhase("review")}
          className="mt-4 min-h-[48px] w-full rounded-lg bg-green-500 px-4 py-3 font-semibold text-white shadow-lg shadow-green-500/20 transition-all duration-150 disabled:opacity-50 hover:bg-green-600 active:scale-[0.99]"
        >
          Review {side.toUpperCase()} trade
        </button>
      )}

      {error ? (
        <p className="mt-3 rounded-lg border border-red-400/30 bg-red-400/5 px-3 py-2.5 text-sm leading-relaxed text-red-200">
          {error}
        </p>
      ) : null}

      <p className="mt-3 text-xs leading-relaxed text-slate-500">
        Prices come from the PREDICT pm-AMM on Solana Devnet. This is play money (mUSDC) —
        never real funds. See the disclosure above the ticket.
      </p>
    </div>
  );
}
