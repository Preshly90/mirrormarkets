/**
 * MarketTicker — live market strip for the landing page.
 *
 * Props-driven: pass the markets from useMarkets (the landing page already
 * has them). Active markets first, capped at 12, rendered as a seamless
 * CSS marquee (content duplicated once, translateX -50% loop), pausing on
 * hover. Transform-only animation, so it stays cheap on a phone.
 *
 * Reduced motion: the marquee becomes a static, horizontally scrollable row
 * (no duplicated content, no animation) — same data, no movement.
 *
 * NOT mounted anywhere yet — the coordinator mounts it in src/app/page.tsx.
 */
"use client";

import Link from "next/link";
import { tickerItems } from "@/lib/animation";
import { usePrefersReducedMotion } from "@/hooks/useAnimatedNumber";
import type { MarketView } from "@/lib/predict/markets";

function TickerRow({ items, ariaHidden = false }: { items: ReturnType<typeof tickerItems>; ariaHidden?: boolean }) {
  return (
    <div aria-hidden={ariaHidden} className="flex shrink-0 items-center">
      {items.map((item) => (
        <Link
          key={item.key}
          href={item.href}
          tabIndex={ariaHidden ? -1 : undefined}
          className="flex shrink-0 items-center gap-2 whitespace-nowrap rounded-full px-4 py-1.5 text-sm text-slate-300 transition-colors hover:text-green-300"
        >
          <span className="max-w-56 truncate font-medium">{item.label}</span>
          <span className="tabular font-semibold text-green-400">
            YES {item.yesPct.toFixed(1)}%
          </span>
          <span aria-hidden className="text-slate-600">·</span>
        </Link>
      ))}
    </div>
  );
}

export function MarketTicker({ markets }: { markets: MarketView[] }) {
  const reduced = usePrefersReducedMotion();
  const items = tickerItems(markets);
  if (items.length === 0) return null;

  if (reduced) {
    return (
      <div className="overflow-x-auto border-y border-slate-500/15 bg-[#0B1220]/60 py-2">
        <TickerRow items={items} />
      </div>
    );
  }

  // Slow and smooth: ~4s per market, floor 24s so a short list still drifts.
  const durationSecs = Math.max(24, items.length * 4);
  return (
    <div className="overflow-hidden border-y border-slate-500/15 bg-[#0B1220]/60 py-2 [mask-image:linear-gradient(to_right,transparent,black_4%,black_96%,transparent)]">
      <div
        className="mm-ticker-track flex w-max hover:[animation-play-state:paused]"
        style={{ animationDuration: `${durationSecs}s` }}
      >
        <TickerRow items={items} />
        <TickerRow items={items} ariaHidden />
      </div>
    </div>
  );
}
