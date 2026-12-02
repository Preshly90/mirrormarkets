"use client";

import Link from "next/link";
import type { MarketView } from "@/lib/predict/markets";
import { formatMusdc, formatPrice, formatTimeLeft } from "@/lib/utils/format";
import { cn } from "@/lib/utils/cn";
import { ResolutionBadge } from "@/components/OracleBadge";
import { useAnimatedNumber } from "@/hooks/useAnimatedNumber";

function statusBadge(status: MarketView["status"]) {
  if (status === "active")
    return "border-green-400/30 bg-green-400/10 text-green-300";
  if (status === "expired")
    return "border-amber-400/30 bg-amber-400/10 text-amber-300";
  return "border-slate-400/30 bg-slate-400/10 text-slate-300";
}

export function MarketCard({ market, isOracle = false }: { market: MarketView; isOracle?: boolean }) {
  // The displayed probability eases to the new value on every 15s refresh
  // instead of jumping; the bar and both numbers share it so they stay
  // in sync. Reduced motion jumps straight to the value.
  const animatedYes = useAnimatedNumber(market.yesPrice);
  const noPrice = 1 - animatedYes;
  const secondsLeft = market.endTs - Math.floor(Date.now() / 1000);
  return (
    <Link
      href={`/market/${market.marketId}`}
      className="block rounded-2xl border border-slate-500/20 bg-[#0B1220] p-5 transition-all duration-200 hover:-translate-y-0.5 hover:border-green-400/40 hover:shadow-lg hover:shadow-black/30"
    >
      <div className="flex items-start justify-between gap-3">
        <h3 className="text-base font-semibold leading-snug text-slate-100">{market.name}</h3>
        <span
          className={cn(
            "shrink-0 rounded-full border px-2 py-0.5 text-xs font-medium capitalize",
            statusBadge(market.status),
          )}
        >
          {market.status}
        </span>
      </div>
      <div className="mt-2">
        <ResolutionBadge isOracle={isOracle} />
      </div>

      {/* Probability is the focal point: big numbers, labels small. */}
      <div className="mt-4 flex items-end justify-between gap-3">
        <div>
          <p className="text-[11px] font-medium uppercase tracking-wide text-slate-500">YES</p>
          <p className="tabular mt-0.5 text-2xl font-bold text-green-400">
            {formatPrice(animatedYes)}
          </p>
        </div>
        <div className="text-right">
          <p className="text-[11px] font-medium uppercase tracking-wide text-slate-500">NO</p>
          <p className="tabular mt-0.5 text-2xl font-bold text-red-400">
            {formatPrice(noPrice)}
          </p>
        </div>
      </div>

      {/* Probability bar: YES share in green, NO share in red. Width eases
          to the new value (transform-free, but a single width transition on
          a 2.5px bar is cheap and is the only honest way to animate it). */}
      <div className="mt-3 flex h-2.5 overflow-hidden rounded-full bg-slate-700/60">
        <div
          className="bg-green-500 transition-[width] duration-300 ease-out"
          style={{ width: `${animatedYes * 100}%` }}
        />
        <div className="flex-1 bg-red-500/80" />
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
        <span className="rounded-full border border-slate-500/25 px-2 py-0.5 text-slate-400">
          {market.category}
        </span>
        <span>
          Liquidity <span className="tabular text-slate-300">{formatMusdc(market.liquidityMicro)}</span>
        </span>
        <span className="tabular">
          {market.status === "active" ? (
            <>Closes in {formatTimeLeft(secondsLeft)}</>
          ) : market.status === "expired" ? (
            "Awaiting resolution"
          ) : (
            "Resolved"
          )}
        </span>
      </div>
    </Link>
  );
}
