/**
 * Leaderboards (Task 5). Separate rankings, each with a minimum-sample gate.
 * Thin-history wallets are never presented as established top traders.
 */
import type { TraderMetrics } from "./metrics";
import { MIN_RESOLVED_FOR_ACCURACY } from "./metrics";

export interface LeaderboardEntry {
  walletId: string;
  walletAddress: string;
  username: string | null;
  metrics: TraderMetrics;
}

export type LeaderboardKind =
  | "roi"
  | "profit"
  | "accuracy"
  | "mostResolved"
  | "mostConsistent";

export interface RankedEntry extends LeaderboardEntry {
  rank: number;
  /** Why this wallet qualifies (sample size shown in the UI). */
  sampleNote: string;
}

const MIN_TRADES_FOR_PROFIT_BOARDS = 3;

function sortAndRank(entries: LeaderboardEntry[], key: (m: TraderMetrics) => number | null, sampleNote: (m: TraderMetrics) => string): RankedEntry[] {
  const qualified = entries.filter((e) => key(e.metrics) !== null);
  qualified.sort((a, b) => (key(b.metrics) as number) - (key(a.metrics) as number));
  return qualified.map((e, i) => ({ ...e, rank: i + 1, sampleNote: sampleNote(e.metrics) }));
}

export function buildLeaderboard(entries: LeaderboardEntry[], kind: LeaderboardKind): RankedEntry[] {
  switch (kind) {
    case "roi":
      return sortAndRank(
        entries.filter((e) => e.metrics.tradesCount >= MIN_TRADES_FOR_PROFIT_BOARDS),
        (m) => m.roiBps,
        (m) => `${m.tradesCount} trades`,
      );
    case "profit":
      return sortAndRank(
        entries.filter((e) => e.metrics.tradesCount >= MIN_TRADES_FOR_PROFIT_BOARDS),
        (m) => m.realizedPnlMicro,
        (m) => `${m.tradesCount} trades`,
      );
    case "accuracy":
      return sortAndRank(
        entries.filter((e) => e.metrics.resolvedCount >= MIN_RESOLVED_FOR_ACCURACY),
        (m) => m.accuracyBps,
        (m) => `${m.correctCount}/${m.resolvedCount} resolved`,
      );
    case "mostResolved":
      return sortAndRank(
        entries.filter((e) => e.metrics.resolvedCount > 0),
        (m) => m.resolvedCount,
        (m) => `${m.resolvedCount} resolved`,
      );
    case "mostConsistent":
      // Consistency = accuracy with a drawdown penalty; requires an accuracy sample.
      return sortAndRank(
        entries.filter((e) => e.metrics.resolvedCount >= MIN_RESOLVED_FOR_ACCURACY),
        (m) =>
          m.accuracyBps === null
            ? null
            : m.accuracyBps - (m.maxDrawdownBps ?? 0),
        (m) => `${m.correctCount}/${m.resolvedCount} resolved`,
      );
  }
}
