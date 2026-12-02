/**
 * Copy engine — pure business logic (Task 4). No I/O, no chain calls, fully
 * unit-tested. The server Route Handlers call these before creating or
 * executing a copy event.
 *
 * copyAmount = min(leaderAmount × copyRatio, maxPerTrade, remainingExposure)
 */
import type { MicroUsdc } from "@/lib/predict/units";
import { micro } from "@/lib/predict/units";

export interface CopySettings {
  copyRatioBps: number; // 0..10000 (5000 = 50%)
  maxPerTradeMicro: number;
  maxExposureMicro: number;
  minTradeMicro: number;
  categories: string[];
  enabled: boolean;
}

export interface CopyContext {
  leaderAmountMicro: number;
  leaderSide: "yes" | "no";
  marketCategory: string;
  marketStatus: "active" | "expired" | "resolved";
  followerBalanceMicro: number;
  currentExposureMicro: number;
}

export interface CopyEvaluation {
  eligible: boolean;
  proposedAmountMicro: MicroUsdc;
  reasons: string[];
}

/** The canonical copy-amount formula. */
export function calcCopyAmount(
  leaderAmountMicro: number,
  settings: CopySettings,
  currentExposureMicro: number,
): MicroUsdc {
  const byRatio = Math.floor((leaderAmountMicro * settings.copyRatioBps) / 10_000);
  const remainingExposure = Math.max(settings.maxExposureMicro - currentExposureMicro, 0);
  return micro(Math.max(Math.min(byRatio, settings.maxPerTradeMicro, remainingExposure), 0));
}

/** Evaluate whether a copy opportunity is eligible and what it would size to. */
export function evaluateCopy(settings: CopySettings, ctx: CopyContext): CopyEvaluation {
  const reasons: string[] = [];
  if (!settings.enabled) reasons.push("Copy trading is disabled for this trader.");
  if (ctx.marketStatus !== "active") reasons.push(`Market is ${ctx.marketStatus}; copying is closed.`);
  if (!settings.categories.includes(ctx.marketCategory)) {
    reasons.push(`Market category "${ctx.marketCategory}" is not in the copy allow-list.`);
  }
  const proposed = calcCopyAmount(ctx.leaderAmountMicro, settings, ctx.currentExposureMicro);
  if (proposed < settings.minTradeMicro) {
    reasons.push(
      `Proposed size ${proposed} micro is below the minimum trade size ${settings.minTradeMicro} micro.`,
    );
  }
  if (proposed > ctx.followerBalanceMicro) {
    reasons.push("Insufficient mUSDC balance for the proposed copy size.");
  }
  return { eligible: reasons.length === 0, proposedAmountMicro: proposed, reasons };
}

/** Idempotency key for a copy event: one leader trade → at most one event per follower. */
export function copyIdempotencyKey(leaderTradeId: string, followerId: string): string {
  return `${leaderTradeId}:${followerId}`;
}
