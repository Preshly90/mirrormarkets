"use client";

import { useState } from "react";
import type { OracleMarketConfig } from "@/lib/predict/oracle";
import {
  buildResolutionReceipt,
  oracleRowToConfig,
  receiptToJson,
  type ResolutionReceipt,
} from "@/lib/predict/receipt";
import type { Database } from "@/lib/supabase/types";
import { AccountLink, TxLink } from "@/components/TxLink";

export type SettlementEventRow =
  Database["public"]["Tables"]["settlement_events"]["Row"];

export type OracleMarketRow =
  Database["public"]["Tables"]["oracle_markets"]["Row"];

/**
 * Verifiable Resolution Receipt (§6.3) — rendered under the settlement
 * panel on settled oracle markets only. Every field comes from chain data
 * (the config account + the indexed SettlementEvent); confidence and
 * verification level are labelled as not recorded on-chain rather than
 * invented — see src/lib/predict/receipt.ts. The full receipt JSON can be
 * copied or downloaded for independent verification.
 */
export function ResolutionReceipt({
  config,
  row,
  event,
}: {
  config: OracleMarketConfig | null;
  row: OracleMarketRow | null;
  event: SettlementEventRow | null;
}) {
  const [copied, setCopied] = useState(false);
  // Chain config wins; the indexed row is the fallback when the chain read
  // failed (labelled configSource: "indexed_cache" in the receipt JSON).
  const effectiveConfig =
    config ?? (row?.status === "settled" ? oracleRowToConfig(row) : null);
  if (!effectiveConfig) return null;
  const receipt: ResolutionReceipt | null = buildResolutionReceipt(
    effectiveConfig,
    event,
    { configSource: config ? "chain" : "indexed_cache" },
  );
  if (!receipt) return null;

  const json = receiptToJson(receipt);
  const copyJson = () => {
    const done = () => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    };
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(json).then(done, () => setCopied(false));
    } else {
      setCopied(false);
    }
  };

  return (
    <div className="mt-5 space-y-4 rounded-xl border border-emerald-400/20 bg-[#0A1128] px-4 py-3.5 text-sm leading-relaxed">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-semibold text-slate-200">Resolution receipt — verifiable</p>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={copyJson}
            className="rounded-lg border border-slate-500/30 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-slate-400/50"
          >
            {copied ? "Copied" : "Copy receipt JSON"}
          </button>
          <a
            href={`data:application/json;charset=utf-8,${encodeURIComponent(json)}`}
            download={`mirrormarkets-receipt-${receipt.marketId}.json`}
            className="rounded-lg border border-slate-500/30 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-slate-400/50"
          >
            Download JSON
          </a>
        </div>
      </div>

      <dl className="grid gap-3 sm:grid-cols-2">
        <div>
          <dt className="text-slate-500">Outcome</dt>
          <dd className="mt-0.5 font-semibold text-slate-100">
            {receipt.outcome === "yes" ? "YES" : receipt.outcome === "no" ? "NO" : "outcome not recorded"} won
            {receipt.fallback ? " · settled via timeout fallback" : ""}
          </dd>
          <dd className="mt-0.5 text-xs text-slate-400">
            {receipt.asset}/USD {receipt.operator} ${receipt.targetPrice.usd}
          </dd>
        </div>
        <div>
          <dt className="text-slate-500">Observed price</dt>
          <dd className="mt-0.5 font-semibold text-slate-100">
            {receipt.observedPrice
              ? `$${receipt.observedPrice.usd} (raw ${receipt.observedPrice.raw}, exponent ${receipt.observedPrice.expo})`
              : "—"}
          </dd>
          <dd className="mt-0.5 text-xs text-slate-400">
            {receipt.observedPrice
              ? `Published ${new Date(receipt.observedPrice.publishedAt).toLocaleString()}`
              : "No observed price recorded on-chain."}
          </dd>
        </div>
        <div>
          <dt className="text-slate-500">Confidence</dt>
          <dd className="mt-0.5 font-semibold text-slate-100">Not recorded on-chain</dd>
          <dd className="mt-0.5 text-xs text-slate-400">
            The program enforces conf/price within {receipt.confidence.enforcedBoundBps / 100}% at
            settle time, but the observed confidence value itself is not stored on-chain and
            cannot be recovered afterwards — so no value is shown.
          </dd>
        </div>
        <div>
          <dt className="text-slate-500">Verification level</dt>
          <dd className="mt-0.5 font-semibold text-slate-100">
            Not recorded on-chain (pre-§2.1)
          </dd>
          <dd className="mt-0.5 text-xs text-slate-400">
            The program does not expose a verification level yet; none is claimed.
          </dd>
        </div>
        <div>
          <dt className="text-slate-500">Refund</dt>
          <dd className="mt-0.5 font-semibold text-slate-100">
            Not available — market settled
          </dd>
          <dd className="mt-0.5 text-xs text-slate-400">
            A settled market can never be refunded; payouts are final. The
            refund path is only for markets that never settle.
            {receipt.refund.escrowKnown
              ? ` Refund escrow balance at receipt time: ${receipt.refund.escrowBalanceMicro} mUSDC micro-units (never payable on this market).`
              : " Escrow balance was not read for this receipt."}
          </dd>
        </div>
        <div>
          <dt className="text-slate-500">Settlement transaction</dt>
          <dd className="mt-0.5 font-semibold text-slate-100">
            {receipt.settlement.signature ? (
              <TxLink signature={receipt.settlement.signature} />
            ) : (
              "Not indexed yet — the indexer fills this in from the confirmed settle transaction."
            )}
          </dd>
          <dd className="mt-0.5 text-xs text-slate-400">
            {receipt.settlement.slot !== null ? `Slot ${receipt.settlement.slot} · ` : ""}
            {receipt.settlement.source === "indexed_settlement_event"
              ? "Source: indexed SettlementEvent"
              : receipt.settlement.source === "config_account"
                ? "Source: config account"
                : "Source: unavailable — run the settlement indexer"}
          </dd>
        </div>
        <div>
          <dt className="text-slate-500">Settler</dt>
          <dd className="mt-0.5 font-semibold text-slate-100">
            {receipt.settlement.settler ? (
              <AccountLink address={receipt.settlement.settler} />
            ) : (
              "Not indexed yet — the settler is recorded only in the SettlementEvent."
            )}
          </dd>
          <dd className="mt-0.5 text-xs text-slate-400">
            Feed {receipt.feedId} · config account {receipt.configPda.slice(0, 12)}…
          </dd>
        </div>
      </dl>

      {receipt.warnings.length > 0 ? (
        <div className="rounded-lg bg-amber-400/10 px-3 py-2.5 text-amber-300">
          <p className="font-semibold">Receipt warnings</p>
          <ul className="mt-1 list-disc pl-5">
            {receipt.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <p className="text-xs text-slate-500">
        Config source:{" "}
        {receipt.configSource === "chain"
          ? "live on-chain read"
          : "indexed cache (live chain read failed — verify against the settlement transaction above)"}
        {" · "}generated {new Date(receipt.generatedAt).toLocaleString()}
      </p>

      <details className="rounded-lg bg-[#0B1220] px-3 py-2.5">
        <summary className="cursor-pointer font-semibold text-slate-200">
          Receipt JSON (machine-verifiable)
        </summary>
        <pre className="mt-2 overflow-x-auto whitespace-pre-wrap break-words font-mono text-xs text-slate-300">
          {json}
        </pre>
      </details>
    </div>
  );
}
