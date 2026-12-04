"use client";

import { useEffect, useState } from "react";
import type { PublicKey } from "@solana/web3.js";
import { ComputeBudgetProgram, Transaction } from "@solana/web3.js";
import type { MarketView } from "@/lib/predict/markets";
import { getConnection } from "@/lib/solana/connection";
import { AccountLink, TxLink } from "@/components/TxLink";
import { useWallet } from "@/components/WalletProvider";
import {
  OPERATOR_LABELS,
  PYTH_FEEDS,
  PYTH_RECEIVER_PROGRAM_ID,
  buildClaimRefundInstruction,
  confPct,
  fetchPushFeedPrice,
  fetchRefundState,
  fromTarget6dp,
  getSettlementProgramId,
  oracleConfigPda,
  resolveRefundUiState,
  shortFeedId,
  type OracleAsset,
  type OracleMarketConfig,
  type PushFeedPrice,
  type RefundState,
  type RefundUiState,
} from "@/lib/predict/oracle";
import type { OracleMarketRow } from "@/hooks/useOracleMarket";

export type OracleSettlementStatus =
  | "pending"
  | "settled"
  | "timeout"
  | "settlement-failed";

export function oracleSettlementStatus(
  status: string,
  endTs: number,
  settleTimeoutSecs: number,
  nowSecs: number = Math.floor(Date.now() / 1000),
): OracleSettlementStatus {
  if (status === "settled") return "settled";
  if (status === "settlement_failed") return "settlement-failed";
  if (nowSecs >= endTs + settleTimeoutSecs) return "timeout";
  return "pending";
}

const STATUS_LABEL: Record<OracleSettlementStatus, string> = {
  pending: "Pending settlement",
  settled: "Settled",
  timeout: "Settlement timed out",
  "settlement-failed": "Settlement failed",
};

/**
 * Resolve a stored asset symbol to a known Pyth feed asset. Returns null
 * for a missing or unknown symbol — callers must render "unknown asset",
 * never silently fall back to SOL: showing the wrong feed would mislead
 * holders about which price settles their market.
 */
export function resolveOracleAsset(
  symbol: string | null | undefined,
): OracleAsset | null {
  if (!symbol) return null;
  return symbol in PYTH_FEEDS ? (symbol as OracleAsset) : null;
}

function formatUsd(value6dp: bigint | number): string {
  return `$${fromTarget6dp(value6dp).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 6,
  })}`;
}

function formatObservedPrice(raw: bigint, expo: number): string {
  const value = Number(raw) * 10 ** expo;
  return `$${value.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 8,
  })}`;
}

/**
 * Oracle settlement panel for the market detail page (oracle markets only).
 * Chain config wins over the Supabase cache for anything settlement-related.
 * Before settlement, the live Pyth price is read from the push-oracle
 * account and labelled display-only — it never settles anything.
 */
export function OracleSettlementPanel({
  market,
  row,
  chainConfig,
  chainError,
  walletPublicKey,
}: {
  market: MarketView;
  row: OracleMarketRow | null;
  chainConfig: OracleMarketConfig | null;
  chainError: string | null;
  /** Connected wallet, when one is connected — the refund eligibility
   *  check is per-wallet (holdings + claim-once record). Null when no
   *  wallet is connected: market-level refund facts still show, but no
   *  refund is promised to an unknown wallet. */
  walletPublicKey?: PublicKey | null;
}) {
  const [livePrice, setLivePrice] = useState<PushFeedPrice | null>(null);
  const [livePriceAge, setLivePriceAge] = useState<number | null>(null);
  const [refund, setRefund] = useState<RefundState | null>(null);
  const [refundError, setRefundError] = useState<string | null>(null);
  // Claim flow (§4.2): the Phase 2 program is deployed (2026-12-04), so
  // the eligible-state button sends a real claim_refund transaction
  // with the connected wallet. Success refreshes the refund read so the
  // panel flips to the claimed state; failure shows the error honestly.
  const { provider: walletProvider } = useWallet();
  const [claiming, setClaiming] = useState(false);
  const [claimSig, setClaimSig] = useState<string | null>(null);
  const [claimError, setClaimError] = useState<string | null>(null);

  const refreshRefund = () => {
    setRefund(null);
    setRefundError(null);
    void fetchRefundState(getConnection(), market.pda, walletPublicKey ?? null)
      .then((state) => setRefund(state))
      .catch((e) =>
        setRefundError(e instanceof Error ? e.message : String(e)),
      );
  };

  const claimRefund = async () => {
    if (!walletProvider || !walletPublicKey || claiming) return;
    setClaiming(true);
    setClaimError(null);
    setClaimSig(null);
    try {
      const ix = await buildClaimRefundInstruction(walletProvider, {
        marketPda: market.pda,
        marketId: market.marketId,
      });
      const tx = new Transaction();
      tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }));
      tx.add(ix);
      const sig = await walletProvider.sendAndConfirm(tx);
      setClaimSig(sig);
      refreshRefund();
    } catch (e) {
      setClaimError(
        e instanceof Error ? e.message : "Refund claim failed.",
      );
    } finally {
      setClaiming(false);
    }
  };

  const asset = resolveOracleAsset(
    chainConfig?.assetSymbol ?? row?.asset_symbol,
  );
  const feed = asset ? PYTH_FEEDS[asset] : null;
  const assetLabel = asset ?? "unknown asset";
  const status = chainConfig?.status ?? row?.status ?? "pending";
  const target6dp = chainConfig
    ? chainConfig.targetPrice6dp
    : BigInt(row?.target_price_6dp ?? 0);
  const operator = chainConfig?.operator ?? row?.operator ?? "above";
  const endTs = chainConfig?.expiryTs ?? market.endTs;
  const observationPolicy =
    chainConfig?.observationPolicy ?? row?.observation_policy ?? "at_expiry";
  const windowSecs =
    chainConfig?.observationWindowSecs ?? row?.observation_window_secs ?? 3600;
  const stalenessSecs =
    chainConfig?.maxStalenessSecs ?? row?.max_staleness_secs ?? 300;
  const maxConfBps = chainConfig?.maxConfBps ?? row?.max_conf_bps ?? 200;
  const settleTimeoutSecs =
    chainConfig?.settleTimeoutSecs ?? row?.settle_timeout_secs ?? 604800;
  const settleStatus = oracleSettlementStatus(status, endTs, settleTimeoutSecs);
  const settled = settleStatus === "settled";
  const finalOutcome = chainConfig?.finalOutcome ?? row?.outcome ?? null;
  const settleSignature = chainConfig?.settleSignature ?? row?.settle_signature ?? null;

  useEffect(() => {
    if (!asset || settled) return;
    let cancelled = false;
    const load = () => {
      void fetchPushFeedPrice(getConnection(), asset)
        .then((p) => {
          if (cancelled) return;
          setLivePrice(p);
          setLivePriceAge(p ? Math.floor(Date.now() / 1000) - p.publishTime : null);
        })
        .catch(() => {
          /* display-only: a failed read just hides the live price */
        });
    };
    load();
    const id = setInterval(load, 30_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [asset, settled]);

  // Refund eligibility (§4.2) — read-only chain reads: escrow ATA
  // balance, dispute account, the wallet's RefundClaim record, holdings
  // and mint supplies. Re-read when the market or the wallet changes.
  // Until the read lands (or if it fails) the panel shows no refund
  // affordance and promises nothing.
  useEffect(() => {
    let cancelled = false;
    setRefund(null);
    setRefundError(null);
    void fetchRefundState(getConnection(), market.pda, walletPublicKey ?? null)
      .then((state) => {
        if (!cancelled) setRefund(state);
      })
      .catch((e) => {
        if (!cancelled)
          setRefundError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      cancelled = true;
    };
    // market.pda is a PublicKey object; depend on its stable string form
    // so the read does not re-fire on every parent render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [market.pda.toBase58(), walletPublicKey?.toBase58()]);

  const timeoutPassed = settleStatus === "timeout";
  const walletTokens =
    refund?.walletYesMicro !== null &&
    refund?.walletYesMicro !== undefined &&
    refund?.walletNoMicro !== null &&
    refund?.walletNoMicro !== undefined
      ? refund.walletYesMicro + refund.walletNoMicro
      : null;
  const refundUi: RefundUiState | "loading" =
    refund === null
      ? refundError
        ? "unknown"
        : "loading"
      : resolveRefundUiState({
          settled,
          timeoutPassed,
          dispute: refund.dispute,
          escrowBalanceMicro: refund.escrowBalanceMicro,
          holdsTokens: walletPublicKey
            ? walletTokens !== null && walletTokens > BigInt(0)
            : null,
          alreadyClaimed: refund.alreadyClaimed,
        });
  // "not-yet-eligible" splits two ways in the copy: the trigger has not
  // fired yet (timeout/dispute), or it has fired but this wallet holds
  // no tokens — nothing to refund to it.
  const triggerMet =
    refund !== null &&
    (refund.dispute === "upheld" || timeoutPassed);
  const escrowFunded =
    refund?.escrowBalanceMicro !== null &&
    refund?.escrowBalanceMicro !== undefined &&
    refund.escrowBalanceMicro > BigInt(0);

  const observedPrice =
    chainConfig?.finalPriceRaw !== null &&
    chainConfig?.finalPriceRaw !== undefined &&
    chainConfig?.finalExpo !== null &&
    chainConfig?.finalExpo !== undefined
      ? formatObservedPrice(chainConfig.finalPriceRaw, chainConfig.finalExpo)
      : row?.observed_price_raw !== null &&
          row?.observed_price_raw !== undefined &&
          row?.observed_expo !== null &&
          row?.observed_expo !== undefined
        ? formatObservedPrice(BigInt(row.observed_price_raw), row.observed_expo)
        : null;
  const observedAt =
    chainConfig?.finalPublishTime ?? (row?.observed_at ? Math.floor(new Date(row.observed_at).getTime() / 1000) : null);
  const observedExpo = chainConfig?.finalExpo ?? row?.observed_expo ?? null;
  const livePriceUsd =
    livePrice && livePrice.priceRaw > BigInt(0)
      ? Number(livePrice.priceRaw) * 10 ** livePrice.expo
      : null;

  return (
    <div className="mt-5 space-y-4 rounded-xl border border-sky-400/20 bg-[#0A1128] px-4 py-3.5 text-sm leading-relaxed">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-semibold text-slate-200">
          Settlement — oracle-resolved by Pyth Network
        </p>
        <span className="rounded-full border border-sky-400/30 bg-sky-400/10 px-3 py-1 text-xs font-medium text-sky-300">
          {STATUS_LABEL[settleStatus]}
        </span>
      </div>

      <dl className="grid gap-3 sm:grid-cols-2">
        <div>
          <dt className="text-slate-500">Price feed</dt>
          {feed ? (
            <>
              <dd className="mt-0.5 font-semibold text-slate-100">
                {asset}/USD ·{" "}
                <a
                  href={feed.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-mono text-xs text-sky-400 underline decoration-sky-400/40 underline-offset-2 hover:text-sky-300"
                >
                  {shortFeedId(feed.feedId)} ↗
                </a>
              </dd>
              <dd className="mt-0.5 text-xs text-slate-400">
                Receiver program <AccountLink address={PYTH_RECEIVER_PROGRAM_ID.toBase58()} />
              </dd>
            </>
          ) : (
            <dd className="mt-0.5 font-semibold text-amber-300">
              Unknown asset — no Pyth feed. The settlement price for this
              market cannot be shown.
            </dd>
          )}
        </div>
        <div>
          <dt className="text-slate-500">Target &amp; expiry</dt>
          <dd className="mt-0.5 font-semibold text-slate-100">
            YES wins if {assetLabel} is {OPERATOR_LABELS[operator]} {formatUsd(target6dp)}
          </dd>
          <dd className="mt-0.5 text-xs text-slate-400">
            Expires {new Date(endTs * 1000).toLocaleString()}
          </dd>
        </div>
      </dl>

      {settled ? (
        <div className="rounded-lg bg-[#0B1220] px-3 py-2.5">
          <p className="font-semibold text-slate-200">
            Settled: {finalOutcome === "yes" ? "YES" : finalOutcome === "no" ? "NO" : "outcome not recorded"} won
          </p>
          <p className="mt-1 text-slate-400">
            Observed price {observedPrice ?? "—"}
            {observedExpo !== null ? ` (exponent ${observedExpo})` : ""}
            {observedAt ? ` · published ${new Date(observedAt * 1000).toLocaleString()}` : ""}
            {(chainConfig?.fallback ?? row?.fallback) ? " · settled via timeout fallback" : ""}
          </p>
          {settleSignature ? (
            <p className="mt-1 text-slate-400">
              Settlement transaction <TxLink signature={settleSignature} />
            </p>
          ) : null}
          <p className="mt-2 text-slate-400">
            A settled market can never be refunded — payouts are final.
            Winning tokens are paid via claim_winnings; losing tokens pay
            nothing.
          </p>
        </div>
      ) : (
        <div className="rounded-lg bg-[#0B1220] px-3 py-2.5">
          <p className="font-semibold text-slate-200">Live Pyth price (display-only)</p>
          <p className="mt-1 text-slate-400">
            {livePriceUsd !== null && livePrice
              ? `${assetLabel} $${livePriceUsd.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 8 })} · confidence ±$${(Number(livePrice.confRaw) * 10 ** livePrice.expo).toFixed(4)} (${confPct(livePrice.confRaw, livePrice.priceRaw).toFixed(2)}% of price) · published ${new Date(livePrice.publishTime * 1000).toLocaleTimeString()}${livePriceAge !== null ? ` (${livePriceAge}s ago)` : ""}`
              : "Live price unavailable right now — the settlement price is read from the Pyth oracle at settle time, not from this display."}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Display-only: this price does not settle the market. Settlement posts a fresh
            Hermes-signed update and the program verifies it on-chain.
          </p>
          {settleStatus === "timeout" ? (
            <p className="mt-2 font-semibold text-amber-300">
              Settlement timeout reached with no valid observation yet — the
              timeout fallback can now settle from the last pre-expiry push
              price. If no observation exists at all, the market stays
              unsettled: see the refund status below for whether a refund
              is available for this market.
            </p>
          ) : null}
        </div>
      )}

      {/* Refund status (§4.2) — shown for every unsettled oracle market.
          The affordance (claim action) appears ONLY in the eligible state;
          every other state says plainly why no refund is available, and
          no state promises a refund the chain cannot pay. */}
      {!settled ? (
        <div className="rounded-lg bg-[#0B1220] px-3 py-2.5">
          <p className="font-semibold text-slate-200">Refund status</p>
          {refundUi === "loading" ? (
            <p className="mt-1 text-slate-400">
              Checking refund status on-chain…
            </p>
          ) : refundUi === "refund-eligible" ? (
            <>
              <p className="mt-1 font-semibold text-emerald-300">
                A refund is available for this wallet.
                {refund?.estimatedRefundMicro !== null &&
                refund?.estimatedRefundMicro !== undefined
                  ? ` Your estimated share of the refund escrow is about ${formatUsd(refund.estimatedRefundMicro)} for your ${walletTokens?.toString() ?? "?"} YES/NO tokens.`
                  : " The escrow is funded and you hold YES/NO tokens in this market."}
              </p>
              <p className="mt-1 text-slate-400">
                The exact payout is computed on-chain at claim time from
                the live escrow balance and token supplies — it may be less
                if other holders claim first. Claiming burns all of your
                YES and NO tokens for this market and can only be done once
                per wallet.
              </p>
              <button
                type="button"
                onClick={() => void claimRefund()}
                disabled={claiming || !walletProvider}
                title={
                  walletProvider
                    ? "Claim your pro-rata refund share from the escrow"
                    : "Connect your wallet to claim a refund"
                }
                className="mt-2 rounded-lg border border-emerald-400/30 bg-emerald-400/10 px-3 py-1.5 text-xs font-medium text-emerald-300 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {claiming ? "Claiming…" : "Claim refund"}
              </button>
              {claimSig ? (
                <p className="mt-1 text-xs text-emerald-300">
                  Refund claimed — <TxLink signature={claimSig} />
                </p>
              ) : null}
              {claimError ? (
                <p className="mt-1 text-xs text-amber-300">
                  Refund claim failed: {claimError}
                </p>
              ) : null}
              {!walletProvider ? (
                <p className="mt-1 text-xs text-slate-500">
                  Connect your wallet to claim — the refund is paid to the
                  wallet holding the YES/NO tokens.
                </p>
              ) : null}
            </>
          ) : refundUi === "refund-claimed" ? (
            <p className="mt-1 text-slate-400">
              You have already claimed a refund for this market
              {refund?.claim
                ? ` — ${formatUsd(refund.claim.amountPaidMicro)} paid for ${refund.claim.tokensBurned.toString()} YES/NO tokens burned`
                : ""}
              . A refund can only be claimed once per wallet, so no further
              refund is available for this wallet on this market.
            </p>
          ) : refundUi === "dispute-active" ? (
            <p className="mt-1 text-amber-300">
              A dispute is active for this market, so settlement and refunds
              are both paused until it is decided. If the challenge is
              upheld, the bond returns to the challenger and refunds open
              for token holders (where a refund escrow was funded); if it is
              rejected, or expires undecided, settlement unblocks. Disputes
              are decided by the project adjudicator key — not by an
              independent third-party adjudicator.
            </p>
          ) : refundUi === "no-escrow" ? (
            <p className="mt-1 text-slate-400">
              No refund is possible for this market. The creator funded no
              refund escrow when this market was created — or the
              escrow&apos;s funds have already been paid out — so there is
              nothing to refund from. The only recovery is redeem_pair
              (1 YES + 1 NO → 1 mUSDC), which needs both sides together and
              does not refund one-sided holders.
            </p>
          ) : refundUi === "not-yet-eligible" && triggerMet && walletPublicKey ? (
            <p className="mt-1 text-slate-400">
              A refund is open for this market, but this wallet holds no YES
              or NO tokens in it, so there is nothing to refund to this
              wallet.
            </p>
          ) : refundUi === "not-yet-eligible" ? (
            <>
              <p className="mt-1 text-slate-400">
                No refund is open yet. A refund can only open if this market
                never settles and either the settle timeout passes or a
                dispute is upheld — and only then for wallets holding YES or
                NO tokens, where the creator funded a refund escrow.
                {escrowFunded
                  ? ` This market's refund escrow is funded (${formatUsd(refund?.escrowBalanceMicro ?? BigInt(0))}).`
                  : ""}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Separately, redeem_pair always lets a YES + NO pair be
                redeemed for 1 mUSDC — it is pair recovery, not a refund for
                one-sided holders.
              </p>
            </>
          ) : (
            <p className="mt-1 text-slate-400">
              {walletPublicKey
                ? "Refund status could not be read from the chain right now — try again later. No refund is shown until eligibility can be verified."
                : "Connect your wallet to check whether you can claim a refund for this market — eligibility depends on your YES/NO holdings and whether you have already claimed."}
            </p>
          )}
        </div>
      ) : null}

      {settleStatus === "settlement-failed" ? (
        <p className="font-semibold text-amber-300">
          Settlement failed and no observation could be found. The market
          stays unsettled, so settlement can be retried — the refund status
          above states whether a refund is available for this market.
        </p>
      ) : null}

      <div>
        <p className="font-semibold text-slate-200">How this market is resolved</p>
        <ul className="mt-1 list-disc space-y-1 pl-5 text-slate-400">
          <li>
            YES wins if the Pyth {assetLabel}/USD price is {OPERATOR_LABELS[operator]}{" "}
            {formatUsd(target6dp)}; otherwise NO wins. The rule was fixed when the market
            was created and cannot change.
          </li>
          <li>
            {observationPolicy === "at_expiry"
              ? `The observed price must have been published within ${Math.round(windowSecs / 60)} minutes after expiry.`
              : `The observed price must be no more than ${stalenessSecs} seconds old at settle time.`}{" "}
            Stale prices are rejected.
          </li>
          <li>
            The price is rejected if its confidence interval is wider than{" "}
            {maxConfBps / 100}% of the price.
          </li>
          <li>
            If no valid observation appears within {Math.round(settleTimeoutSecs / 86400)} days
            after expiry, the fallback settles from the last pre-expiry push-oracle price —
            a fixed rule, not anyone&apos;s choice.
          </li>
          <li>
            No one — not the creator, not the MirrorMarkets team — can change the outcome
            after creation. Settlement is permissionless: anyone can submit the settle
            transaction once the market has expired.
          </li>
          <li>
            If the market never settles, a refund is possible only where the
            creator funded a refund escrow at creation, and only after the
            settle timeout passes or a dispute is upheld — for wallets that
            hold YES or NO tokens and have not claimed before. See the refund
            status above; a settled market can never be refunded.
          </li>
        </ul>
        <p className="mt-2 text-xs text-slate-500">
          Market account <AccountLink address={market.pda.toBase58()} />
          {chainConfig ? (
            <>
              {" · "}config account{" "}
              <AccountLink address={oracleConfigPda(market.pda)[0].toBase58()} />
              {" · "}settlement program{" "}
              <AccountLink address={getSettlementProgramId().toBase58()} />
            </>
          ) : (
            " · settlement program not deployed yet — this panel shows the indexed cache until the program deploys"
          )}
          {chainError ? ` · on-chain read failed (${chainError}) — showing indexed cache` : ""}
        </p>
      </div>
    </div>
  );
}
