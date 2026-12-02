"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { buildLeaderboard, type LeaderboardEntry, type LeaderboardKind } from "@/lib/analytics/leaderboard";
import type { TraderMetrics } from "@/lib/analytics/metrics";
import { DEMO_WALLETS, type DemoWalletIdentity } from "@/lib/wallet/demo-wallets";
import { useTraderStats } from "@/hooks/useTraderStats";
import { EmptyState } from "@/components/EmptyState";
import { formatMusdc, shortAddress } from "@/lib/utils/format";
import { getSupabase } from "@/lib/supabase/client";
import { supabaseConfigured } from "@/lib/config";
import { cn } from "@/lib/utils/cn";

const BOARDS: { kind: LeaderboardKind; title: string; blurb: string }[] = [
  {
    kind: "roi",
    title: "Realized ROI",
    blurb: "Realized P&L ÷ total staked. Minimum 3 trades to qualify.",
  },
  {
    kind: "profit",
    title: "Realized profit",
    blurb: "Total realized P&L in mUSDC. Minimum 3 trades to qualify.",
  },
  {
    kind: "accuracy",
    title: "Accuracy",
    blurb: "Resolved predictions only. Minimum 5 resolved to qualify.",
  },
  {
    kind: "mostResolved",
    title: "Most resolved",
    blurb: "Most resolved predictions — the deepest track record.",
  },
  {
    kind: "mostConsistent",
    title: "Most consistent",
    blurb: "Accuracy penalized by max drawdown. Minimum 5 resolved to qualify.",
  },
];

function emptyMetrics(): TraderMetrics {
  return {
    resolvedCount: 0,
    correctCount: 0,
    accuracyBps: null,
    realizedPnlMicro: 0,
    totalStakedMicro: 0,
    roiBps: null,
    avgPositionMicro: 0,
    maxDrawdownBps: null,
    tradesCount: 0,
    byCategory: {},
    window7d: { trades: 0, resolved: 0, correct: 0, pnlMicro: 0 },
    window30d: { trades: 0, resolved: 0, correct: 0, pnlMicro: 0 },
    window90d: { trades: 0, resolved: 0, correct: 0, pnlMicro: 0 },
    sampleSufficient: false,
  };
}

function metricValue(kind: LeaderboardKind, m: TraderMetrics): string {
  switch (kind) {
    case "roi":
      return m.roiBps === null ? "—" : `${(m.roiBps / 100).toFixed(1)}%`;
    case "profit":
      return formatMusdc(m.realizedPnlMicro);
    case "accuracy":
      return m.accuracyBps === null ? "—" : `${(m.accuracyBps / 100).toFixed(1)}%`;
    case "mostResolved":
      return String(m.resolvedCount);
    case "mostConsistent":
      return m.accuracyBps === null
        ? "—"
        : `${((m.accuracyBps - (m.maxDrawdownBps ?? 0)) / 100).toFixed(1)}%`;
  }
}

/**
 * Demo-wallet row with per-wallet truth: the badge reflects the wallet's
 * actual verified history from user_stats (live), not a blanket claim.
 * A/B now have verified trades; C genuinely has none yet.
 */
function DemoWalletRow({ wallet }: { wallet: DemoWalletIdentity }) {
  const { stats, loading } = useTraderStats(wallet.address ?? null);
  const badge = loading
    ? "ILLUSTRATIVE"
    : stats?.hasHistory
      ? `ILLUSTRATIVE · ${stats.tradesCount} verified trade${stats.tradesCount === 1 ? "" : "s"} · ${stats.correctCount}/${stats.resolvedCount} resolved`
      : "ILLUSTRATIVE · no verified history yet";
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-500/20 bg-[#0A1128] px-4 py-3.5">
      {wallet.address ? (
        <Link href={`/trader/${wallet.address}`} className="font-semibold text-slate-100 hover:text-green-300">
          {wallet.label} <span className="font-normal text-slate-400">— {wallet.role}</span>
        </Link>
      ) : (
        <span className="font-semibold text-slate-100">
          {wallet.label} <span className="font-normal text-slate-400">— {wallet.role}</span>
        </span>
      )}
      <span className="rounded-full border border-amber-400/30 bg-amber-400/10 px-2 py-0.5 text-xs text-amber-300">
        {badge}
      </span>
    </li>
  );
}

/**
 * Leaderboard — five separate rankings, each with its sample size and
 * minimum-sample gating. Thin-history wallets never appear as established
 * top traders; empty boards say "insufficient data" instead of showing zeros.
 */
export default function LeaderboardPage() {
  const [entries, setEntries] = useState<LeaderboardEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [activeBoard, setActiveBoard] = useState<LeaderboardKind>("roi");

  useEffect(() => {
    if (!supabaseConfigured()) return;
    const sb = getSupabase();
    if (!sb) return;
    setLoading(true);
    void sb
      .from("user_stats")
      .select("wallet_address, resolved_count, correct_count, accuracy_bps, realized_pnl_micro, total_staked_micro, roi_bps, trades_count, sample_sufficient")
      .order("trades_count", { ascending: false })
      .limit(100)
      .then(({ data }) => {
        setEntries(
          (data ?? []).map((r) => ({
            walletId: r.wallet_address,
            walletAddress: r.wallet_address,
            username: null,
            metrics: {
              ...emptyMetrics(),
              resolvedCount: r.resolved_count ?? 0,
              correctCount: r.correct_count ?? 0,
              accuracyBps: r.accuracy_bps ?? null,
              realizedPnlMicro: Number(r.realized_pnl_micro ?? 0),
              totalStakedMicro: Number(r.total_staked_micro ?? 0),
              roiBps: r.roi_bps ?? null,
              tradesCount: r.trades_count ?? 0,
              sampleSufficient: Boolean(r.sample_sufficient),
            },
          })),
        );
        setLoading(false);
      });
  }, []);

  const ranked = buildLeaderboard(entries, activeBoard);
  const board = BOARDS.find((b) => b.kind === activeBoard) ?? BOARDS[0];

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-3xl font-bold tracking-tight text-slate-50">Leaderboard</h1>
        <p className="mt-1 max-w-2xl text-sm leading-relaxed text-slate-400">
          Five separate rankings, each gated on sample size. A trader with fewer than 5
          resolved predictions can never top the accuracy board, and a trader with
          fewer than 3 trades can never top the profit boards — thin histories show as
          &ldquo;insufficient data&rdquo;, not as zeros.
        </p>
      </div>

      {!supabaseConfigured() ? (
        <div className="rounded-xl border border-amber-400/30 bg-amber-400/5 px-4 py-3 text-sm leading-relaxed text-amber-100/90">
          Leaderboards are computed from the verified-trade index in Supabase, which is
          not configured yet. The demo wallets below are listed as illustrative entries
          — they are not ranked.
        </div>
      ) : null}

      <div className="flex flex-wrap gap-2">
        {BOARDS.map((b) => (
          <button
            key={b.kind}
            type="button"
            onClick={() => setActiveBoard(b.kind)}
            className={cn(
              "min-h-[40px] rounded-full border px-4 py-2 text-sm font-medium",
              activeBoard === b.kind
                ? "border-green-400 bg-green-400/15 text-green-300"
                : "border-slate-500/30 text-slate-300 hover:border-green-400/50",
            )}
          >
            {b.title}
          </button>
        ))}
      </div>

      <div className="rounded-2xl border border-slate-500/20 bg-[#0B1220] p-5 sm:p-6">
        <h2 className="text-lg font-semibold tracking-tight text-slate-100">{board.title}</h2>
        <p className="mt-1 text-sm text-slate-400">{board.blurb}</p>
        <div className="mt-5">
          {loading ? (
            <p className="text-sm text-slate-400">Loading rankings…</p>
          ) : ranked.length === 0 ? (
            <EmptyState
              title="Insufficient data"
              body={
                <p>
                  No trader meets the minimum sample for this board yet. Rankings are built
                  only from verified on-chain trades — nothing is ranked on promises.
                </p>
              }
              className="py-6"
            />
          ) : (
            <ol className="space-y-2">
              {ranked.map((entry) => (
                <li
                  key={entry.walletAddress}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-500/20 bg-[#0A1128] px-4 py-3.5 text-sm transition-colors hover:border-slate-500/40"
                >
                  <span className="flex min-w-0 items-center gap-3">
                    <span
                      className={cn(
                        "tabular flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold",
                        entry.rank <= 3
                          ? "border border-green-400/40 bg-green-400/10 text-green-300"
                          : "border border-slate-500/30 text-slate-400",
                      )}
                    >
                      {entry.rank}
                    </span>
                    <Link
                      href={`/trader/${entry.walletAddress}`}
                      className="font-semibold text-slate-100 hover:text-green-300"
                    >
                      {entry.username ?? shortAddress(entry.walletAddress)}
                    </Link>
                    <span className="text-xs text-slate-500">{entry.sampleNote}</span>
                  </span>
                  <span className="tabular font-semibold text-slate-100">
                    {metricValue(activeBoard, entry.metrics)}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </div>
      </div>

      {/* Demo wallets — illustrative only, never ranked */}
      <div className="rounded-2xl border border-slate-500/20 bg-[#0B1220] p-5 sm:p-6">
        <h2 className="text-lg font-semibold tracking-tight text-slate-100">Demo wallets (illustrative)</h2>
        <p className="mt-1 text-sm text-slate-400">
          The three demo wallets for the judge walkthrough. They are illustrative demo
          accounts, not organic users, so they are not ranked on any board — but their
          on-chain history, where it exists, is real. Open a profile to see it.
        </p>
        <ul className="mt-4 space-y-2 text-sm">
          {DEMO_WALLETS.map((w) => (
            <DemoWalletRow key={w.id} wallet={w} />
          ))}
        </ul>
      </div>
    </div>
  );
}
