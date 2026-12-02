/**
 * Pre-execution validation for a copy trade (Task 4). Run on the server at
 * review time AND immediately before the follower signs — the market may have
 * expired or resolved between the two. Every failure is a typed reason the UI
 * can show; nothing here moves funds or signs anything.
 */
import type { MarketStatus } from "@/lib/predict/markets";
import type { MicroUsdc } from "@/lib/predict/units";

export interface CopyPreExecutionCheck {
  ok: boolean;
  failures: string[];
}

export interface CopyPreExecutionInput {
  marketStatus: MarketStatus;
  proposedAmountMicro: MicroUsdc;
  minTradeMicro: number;
  followerBalanceMicro: number;
  remainingExposureMicro: number;
  quoteFresh: boolean; // was the quote fetched at review time (not the leader's)?
  alreadyExecuted: boolean; // has this copy event already been executed?
  copyEnabled: boolean;
}

export function validateCopyExecution(input: CopyPreExecutionInput): CopyPreExecutionCheck {
  const failures: string[] = [];
  if (!input.copyEnabled) failures.push("Copy trading is disabled for this trader.");
  if (input.alreadyExecuted) failures.push("This copy event has already been executed.");
  if (input.marketStatus !== "active") failures.push(`Market is ${input.marketStatus}; cannot trade.`);
  if (!input.quoteFresh) failures.push("Quote is stale — fetch a fresh quote before signing.");
  if (input.proposedAmountMicro < input.minTradeMicro) {
    failures.push("Proposed amount is below the minimum trade size.");
  }
  if (input.proposedAmountMicro > input.remainingExposureMicro) {
    failures.push("Proposed amount exceeds the remaining exposure allowance.");
  }
  if (input.proposedAmountMicro > input.followerBalanceMicro) {
    failures.push("Insufficient mUSDC balance.");
  }
  return { ok: failures.length === 0, failures };
}
