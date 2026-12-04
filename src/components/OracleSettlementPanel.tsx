"use client";

import { useEffect, useState } from "react";
import type { MarketView } from "@/lib/predict/markets";
import { getConnection } from "@/lib/solana/connection";
import { AccountLink, TxLink } from "@/components/TxLink";
import {
  OPERATOR_LABELS,
  PYTH_FEEDS,
  PYTH_RECEIVER_PROGRAM_ID,
  confPct,
  fetchPushFeedPrice,
  fromTarget6dp,
  getSettlementProgramId,
  oracleConfigPda,
  shortFeedId,
  type OracleAsset,
  type OracleMarketConfig,
  type PushFeedPrice,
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
}: {
  market: MarketView;
  row: OracleMarketRow | null;
  chainConfig: OracleMarketConfig | null;
  chainError: string | null;
}) {
  const [livePrice, setLivePrice] = useState<PushFeedPrice | null>(null);
  const [livePriceAge, setLivePriceAge] = useState<number | null>(null);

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
              unsettled and there is no refund: the only recovery is
              redeem_pair, which needs a YES and a NO token together
              (1 YES + 1 NO → 1 mUSDC) and does not refund one-sided holders.
            </p>
          ) : null}
        </div>
      )}

      {settleStatus === "settlement-failed" ? (
        <p className="font-semibold text-amber-300">
          Settlement failed and no observation could be found. The market cannot be
          resolved and there is no refund — the only recovery is redeem_pair
          (1 YES + 1 NO → 1 mUSDC), which needs both sides together and does
          not refund one-sided holders.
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
