"use client";

import Link from "next/link";
import { useTraderStats } from "@/hooks/useTraderStats";
import { formatMusdc } from "@/lib/utils/format";import { AccountLink } from "@/components/TxLink";

export interface TraderCardData {
  address: string | null;
  label: string;
  role: string;
  /** True when this card is a demo/illustrative profile, not verified history. */
  illustrative?: boolean;
  href?: string;
}

/**
 * TraderCard — public trader summary. Stats come only from verified trades
 * (useTraderStats / user_stats). A missing row means "no verified history
 * yet" — never zeros presented as a record. Demo wallets are labelled
 * ILLUSTRATIVE.
 */
export function TraderCard({ trader }: { trader: TraderCardData }) {
  const { stats, loading } = useTraderStats(trader.address);

  const accuracy =
    stats?.accuracyBps !== null && stats?.accuracyBps !== undefined
      ? `${(stats.accuracyBps / 100).toFixed(1)}%`
      : null;

  const initial = (trader.label.trim().charAt(0) || "T").toUpperCase();

  const inner = (
    <div className="rounded-2xl border border-slate-500/20 bg-[#0B1220] p-5 transition-all duration-200 hover:border-green-400/40 hover:shadow-lg hover:shadow-black/30">
      <div className="flex items-start gap-3">
        <span
          aria-hidden
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-green-400/30 bg-green-400/10 text-lg font-bold text-green-300"
        >
          {initial}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold text-slate-100">{trader.label}</p>
          <p className="truncate text-xs text-slate-400">{trader.role}</p>
        </div>
        {trader.illustrative ? (
          <span className="shrink-0 rounded-full border border-amber-400/30 bg-amber-400/10 px-2 py-0.5 text-xs text-amber-300">
            ILLUSTRATIVE
          </span>
        ) : null}
      </div>

      {trader.address ? (
        <p className="mt-3 font-mono text-xs text-slate-400">
          <AccountLink address={trader.address} />
        </p>
      ) : (
        <p className="mt-3 text-xs leading-relaxed text-slate-500">
          Address is provisioned in this browser when you switch to this wallet.
        </p>
      )}

      {loading ? (
        <p className="mt-4 text-sm text-slate-400">Loading stats…</p>
      ) : !stats?.hasHistory ? (
        <p className="mt-4 text-sm text-slate-500">
          Insufficient data — no verified trade history yet.
        </p>
      ) : (
        <dl className="mt-4 grid grid-cols-3 gap-2 text-center">
          <div className="rounded-lg bg-[#0A1128] px-2 py-2.5">
            <dt className="text-[11px] uppercase tracking-wide text-slate-500">Accuracy</dt>
            <dd className="tabular mt-0.5 font-semibold text-slate-100">
              {accuracy ?? "—"}
              {stats.resolvedCount < 5 ? "*" : ""}
            </dd>
          </div>
          <div className="rounded-lg bg-[#0A1128] px-2 py-2.5">
            <dt className="text-[11px] uppercase tracking-wide text-slate-500">Realized P&amp;L</dt>
            <dd className="tabular mt-0.5 font-semibold text-slate-100">
              {formatMusdc(stats.realizedPnlMicro)}
            </dd>
          </div>
          <div className="rounded-lg bg-[#0A1128] px-2 py-2.5">
            <dt className="text-[11px] uppercase tracking-wide text-slate-500">Resolved</dt>
            <dd className="tabular mt-0.5 font-semibold text-slate-100">
              {stats.correctCount}/{stats.resolvedCount}
            </dd>
          </div>
        </dl>
      )}

      <p className="mt-4 text-xs text-slate-500">
        {stats?.hasHistory ? (
          <>
            {stats.followers} follower{stats.followers === 1 ? "" : "s"} · {stats.tradesCount}{" "}
            trade{stats.tradesCount === 1 ? "" : "s"}
          </>
        ) : (
          "Stats load once this wallet has verified on-chain trades."
        )}
      </p>
      {stats && stats.resolvedCount > 0 && stats.resolvedCount < 5 ? (
        <p className="mt-1 text-xs text-slate-500">
          * Accuracy needs ≥5 resolved predictions to be meaningful.
        </p>
      ) : null}
    </div>
  );

  if (trader.href) {
    return (
      <Link href={trader.href} className="block">
        {inner}
      </Link>
    );
  }
  return inner;
}
