"use client";

import Link from "next/link";
import type { MarketView } from "@/lib/predict/markets";
import { formatMusdc, formatPrice, formatTimeLeft } from "@/lib/utils/format";
import { cn } from "@/lib/utils/cn";

function statusBadge(status: MarketView["status"]) {
  if (status === "active")
    return "border-green-400/30 bg-green-400/10 text-green-300";
  if (status === "expired")
    return "border-amber-400/30 bg-amber-400/10 text-amber-300";
  return "border-slate-400/30 bg-slate-400/10 text-slate-300";
}

export function MarketCard({ market }: { market: MarketView }) {
  const noPrice = 1 - market.yesPrice;
  const secondsLeft = market.endTs - Math.floor(Date.now() / 1000);
  return (
    <Link
      href={`/market/${market.marketId}`}
      className="block rounded-xl border border-slate-500/20 bg-[#0B1220] p-4 transition-colors hover:border-green-400/40 hover:bg-[#101a33]"
    >
      <div className="flex items-start justify-between gap-3">
        <h3 className="font-semibold leading-snug text-slate-100">{market.name}</h3>
        <span
          className={cn(
            "shrink-0 rounded-full border px-2 py-0.5 text-xs font-medium capitalize",
            statusBadge(market.status),
          )}
        >
          {market.status}
        </span>
      </div>

      <div className="mt-3 flex items-center gap-2 text-sm">
        <span className="font-semibold text-green-400">YES {formatPrice(market.yesPrice)}</span>
        <span className="text-slate-500">·</span>
        <span className="font-semibold text-red-400">NO {formatPrice(noPrice)}</span>
      </div>

      {/* Probability bar: YES share in green, NO share in red */}
      <div className="mt-2 flex h-2 overflow-hidden rounded-full bg-slate-700/60">
        <div className="bg-green-500" style={{ width: `${market.yesPrice * 100}%` }} />
        <div className="flex-1 bg-red-500/80" />
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-400">
        <span className="rounded-full border border-slate-500/25 px-2 py-0.5">{market.category}</span>
        <span>
          Liquidity <span className="tabular text-slate-200">{formatMusdc(market.liquidityMicro)}</span>
        </span>
        <span>
          {market.status === "active" ? (
            <>
              Closes in <span className="tabular text-slate-200">{formatTimeLeft(secondsLeft)}</span>
            </>
          ) : market.status === "expired" ? (
            "Awaiting resolution"
          ) : (
            "Resolved"
          )}
        </span>
        <span className="text-slate-500">#{market.marketId}</span>
      </div>
    </Link>
  );
}
