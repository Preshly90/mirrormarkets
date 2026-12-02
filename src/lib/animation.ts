/**
 * animation.ts — pure, browser-free helpers behind the animated interface.
 * Everything here is a pure function so it is unit-testable in node; the
 * hooks in src/hooks/useAnimatedNumber.ts are the thin React/rAF wrappers.
 */
import type { MarketView } from "@/lib/predict/markets";
import type { FeedItem } from "@/hooks/useFeed";

/** True when the user asked the OS for reduced motion. SSR-safe. */
export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Ease-out cubic: fast start, gentle landing (micro-interactions). */
export function easeOutCubic(t: number): number {
  const clamped = Math.min(1, Math.max(0, t));
  return 1 - Math.pow(1 - clamped, 3);
}

/**
 * One step of an eased value animation. Pure: given the start/end values,
 * how far into the animation we are, and the total duration, return the
 * current value. Clamped to `to` once elapsed >= duration.
 */
export function interpolateValue(
  from: number,
  to: number,
  elapsedMs: number,
  durationMs: number,
): number {
  if (!Number.isFinite(from) || !Number.isFinite(to)) return to;
  if (durationMs <= 0 || elapsedMs >= durationMs) return to;
  if (elapsedMs <= 0) return from;
  return from + (to - from) * easeOutCubic(elapsedMs / durationMs);
}

export type Direction = "up" | "down" | "same" | "none";

/**
 * Honest direction between two readings of the same figure. `prev === null`
 * (no previous reading yet) is "none" — never invent a trend from one value.
 * Used for TraderCard rise/fall indicators.
 */
export function directionOf(prev: number | null | undefined, next: number): Direction {
  if (prev === null || prev === undefined || !Number.isFinite(prev)) return "none";
  if (next > prev) return "up";
  if (next < prev) return "down";
  return "same";
}

export interface TickerItem {
  key: string;
  label: string;
  /** YES probability as a 0–100 number (one decimal when formatted). */
  yesPct: number;
  href: string;
}

/**
 * Map live markets to ticker rows. Active markets first (they are the ones
 * still tradable), then expired/resolved; capped so the strip stays light.
 * Pure — the MarketTicker component only renders what this returns.
 */
export function tickerItems(markets: MarketView[], limit = 12): TickerItem[] {
  const rank = (m: MarketView) => (m.status === "active" ? 0 : 1);
  return [...markets]
    .sort((a, b) => rank(a) - rank(b) || b.liquidityMicro - a.liquidityMicro)
    .slice(0, limit)
    .map((m) => ({
      key: String(m.marketId),
      label: m.name,
      yesPct: Math.min(100, Math.max(0, m.yesPrice * 100)),
      href: `/market/${m.marketId}`,
    }));
}

/**
 * Ids present in `items` but not in `prevIds` — the genuinely new feed
 * entries that deserve a slide-in animation. A 15s refresh that returns the
 * same ids yields an empty set, so the list never re-animates wholesale.
 */
export function newFeedItemIds(prevIds: ReadonlySet<string>, items: FeedItem[]): string[] {
  const fresh: string[] = [];
  for (const item of items) {
    if (!prevIds.has(item.id)) fresh.push(item.id);
  }
  return fresh;
}
