"use client";

import { cn } from "@/lib/utils/cn";

/**
 * Resolution badge — shown on every market card and detail page.
 * Oracle markets: "Oracle-settled". Creator-resolved markets keep the
 * existing "creator resolves" label. A creator-resolved market is never
 * presented as oracle-settled.
 */
export function ResolutionBadge({ isOracle }: { isOracle: boolean }) {
  if (isOracle) {
    return (
      <span
        title="Settled by Pyth Network oracle — no one can change the outcome"
        className={cn(
          "shrink-0 rounded-full border px-2 py-0.5 text-xs font-medium",
          "border-sky-400/30 bg-sky-400/10 text-sky-300",
        )}
      >
        Oracle-settled
      </span>
    );
  }
  return (
    <span
      title="Resolved manually by the market creator"
      className="shrink-0 rounded-full border border-slate-500/25 px-2 py-0.5 text-xs font-medium text-slate-400"
    >
      Creator resolves
    </span>
  );
}
