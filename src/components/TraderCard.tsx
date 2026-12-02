"use client";

import Link from "next/link";
import { useTraderStats } from "@/hooks/useTraderStats";
import { useAnimatedNumber, usePrevious } from "@/hooks/useAnimatedNumber";
import { directionOf, type Direction } from "@/lib/animation";
import { formatMusdc } from "@/lib/utils/format";import { AccountLink } from "@/components/TxLink";

/**
 * DirectionMark — a rise/fall glyph derived ONLY from the previous verified
 * reading of the same figure (usePrevious). No previous reading, no arrow:
 * a trend is never invented from a single value. Equal values show nothing.
 */
function DirectionMark({ direction, label }: { direction: Direction; label: string }) {
  if (direction === "up") {
    return (
      <span className="ml-1 text-xs text-green-400" title={`${label} rose since the last refresh`} aria-label={`${label} rose`}>
        ▲
      </span>
    );
  }
  if (direction === "down") {
    return (
      <span className="ml-1 text-xs text-red-400" title={`${label} fell since the last refresh`} aria-label={`${label} fell`}>
        ▼
      </span>
    );
  }
  return null;
}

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

  // Animated figures: ease to the new verified value on refresh; jump
  // straight there under reduced motion. Direction arrows compare against
  // the previous render's verified value only — never fabricated.
  const animatedPnl = useAnimatedNumber(stats?.realizedPnlMicro ?? 0);
  const animatedAccuracyBps = useAnimatedNumber(stats?.accuracyBps ?? 0);
  const prevPnl = usePrevious(stats?.realizedPnlMicro);
  const prevAccuracyBps = usePrevious(stats?.accuracyBps);
  const pnlDirection = directionOf(prevPnl, stats?.realizedPnlMicro ?? 0);
  const accuracyDirection = directionOf(prevAccuracyBps, stats?.accuracyBps ?? 0);

  const accuracy =
    stats?.accuracyBps !== null && stats?.accuracyBps !== undefined
      ? `${(animatedAccuracyBps / 100).toFixed(1)}%`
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
        // Neutral skeleton while the fetch is in flight: no figures, no
        // "insufficient data" claim — that text only appears after a fetch
        // has completed AND confirmed no verified history.
        <div
          aria-busy="true"
          aria-label="Loading trader stats"
          className="mt-4 grid grid-cols-3 gap-2 text-center"
        >
          {[0, 1, 2].map((i) => (
            <div key={i} className="rounded-lg bg-[#0A1128] px-2 py-2.5">
              <div className="mx-auto h-2.5 w-12 animate-pulse rounded bg-slate-500/30 motion-reduce:animate-none" />
              <div className="mx-auto mt-2 h-4 w-14 animate-pulse rounded bg-slate-500/30 motion-reduce:animate-none" />
            </div>
          ))}
        </div>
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
              <DirectionMark direction={accuracyDirection} label="Accuracy" />
            </dd>
          </div>
          <div className="rounded-lg bg-[#0A1128] px-2 py-2.5">
            <dt className="text-[11px] uppercase tracking-wide text-slate-500">Realized P&amp;L</dt>
            <dd className="tabular mt-0.5 font-semibold text-slate-100">
              {formatMusdc(animatedPnl)}
              <DirectionMark direction={pnlDirection} label="Realized P&L" />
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
      <Link href={trader.href} className="block transition-transform duration-150 active:scale-[0.99]">
        {inner}
      </Link>
    );
  }
  return inner;
}
