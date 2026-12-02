"use client";

import { useEffect, useMemo, useRef } from "react";
import Link from "next/link";
import type { FeedItem } from "@/hooks/useFeed";
import { formatMusdc, formatPrice, shortAddress } from "@/lib/utils/format";
import { TxLink } from "@/components/TxLink";
import { EmptyState } from "@/components/EmptyState";
import { supabaseConfigured } from "@/lib/config";
import { newFeedItemIds } from "@/lib/animation";

/**
 * FeedList — Mirror Feed: verified trades by followed wallets (newest first).
 * Only verified trades are ever recorded, so the feed never shows an
 * unconfirmed trade. Empty when Supabase is not configured.
 *
 * `scope="platform"` is the landing-page feed: it shows recent verified
 * trades from across MirrorMarkets (useFeed(null) applies no wallet filter,
 * and the trades table is publicly readable), so its empty state says so.
 * The default `scope="followed"` is a single trader's (or followed
 * traders') activity, e.g. on a trader profile page.
 */
export function FeedList({
  items,
  loading,
  showCopyButton = false,
  onCopy,
  scope = "followed",
}: {
  items: FeedItem[];
  loading?: boolean;
  showCopyButton?: boolean;
  onCopy?: (item: FeedItem) => void;
  scope?: "platform" | "followed";
}) {
  // Slide-in animation for genuinely NEW items only: ids seen on a previous
  // render never re-animate, so the 15s refresh doesn't replay the list.
  // (On first mount every item is new, so the list animates in once.)
  const seenIdsRef = useRef<ReadonlySet<string>>(new Set());
  const freshIds = useMemo(
    () => new Set(newFeedItemIds(seenIdsRef.current, items)),
    [items],
  );
  useEffect(() => {
    seenIdsRef.current = new Set(items.map((i) => i.id));
  }, [items]);

  if (loading) {
    // Neutral skeleton while the fetch is in flight — never the empty state
    // before the fetch has completed.
    return (
      <ul aria-busy="true" aria-label="Loading activity" className="space-y-3">
        {[0, 1, 2].map((i) => (
          <li
            key={i}
            className="rounded-xl border border-slate-500/20 bg-[#0B1220] px-4 py-3.5"
          >
            <div className="h-4 w-3/4 animate-pulse rounded bg-slate-500/30 motion-reduce:animate-none" />
            <div className="mt-2 h-3 w-1/2 animate-pulse rounded bg-slate-500/20 motion-reduce:animate-none" />
          </li>
        ))}
      </ul>
    );
  }
  if (items.length === 0) {
    if (scope === "platform") {
      return (
        <EmptyState
          title="Quiet right now — here's what lands here"
          body={
            <>
              <p>
                Every verified trade made across MirrorMarkets shows up here —
                who traded, which side they took, how much, and a Solscan link so
                you can check it yourself. Follow a trader and their trades stand
                out in your feed too — with a Copy button on each one.
              </p>
              {/* Example entry, clearly labelled as such: a real verified
                  trade from the demo walkthrough (Trader A, 5 mUSDC YES on
                  "Will SOL trade above $73 in the next 2 hours?", confirmed
                  on-chain), shown only so a first-time visitor knows what an
                  entry looks like. It is not a live trade. */}
              <div className="mt-4 rounded-xl border border-dashed border-slate-500/40 bg-[#0A1128] px-4 py-3.5 text-left">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  Example — what an entry looks like
                </p>
                <p className="mt-2 text-sm">
                  <Link
                    href="/trader/2TLJmckmT2m47mZXVSMMkGpEy1fxFrKCYuGPkNzF4C1E"
                    className="font-semibold text-slate-100 hover:text-green-300"
                  >
                    Trader A
                  </Link>{" "}
                  bought <span className="font-semibold text-green-400">YES</span>{" "}
                  <span className="tabular font-semibold text-slate-100">5 mUSDC</span>{" "}
                  on{" "}
                  <Link
                    href="/market/20657844745389"
                    className="font-semibold text-slate-100 hover:text-green-300"
                  >
                    Will SOL trade above $73 in the next 2 hours?
                  </Link>
                </p>
                <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-400">
                  <span>
                    Price <span className="tabular text-slate-200">0.50</span>
                  </span>
                  <TxLink signature="5GhhdueBHsZzRYB9DsbAK3Hka5GAbGkypEJ6MX4QHUFovyDApbkcRETRYkYYvXr3JgdTatomx9SomE5PV6abxGQS" />
                  <span
                    title="Live entries have a Copy this trade button"
                    className="rounded-lg border border-green-400/40 px-2 py-1 font-semibold text-green-300"
                  >
                    Copy this trade
                  </span>
                </div>
              </div>
              {supabaseConfigured() ? null : (
                <p className="mt-3">
                  Social features need Supabase configured (see .env.example). On-chain
                  trading works without it.
                </p>
              )}
            </>
          }
          action={
            <Link
              href="/discover"
              className="rounded-lg bg-green-500 px-4 py-2.5 text-sm font-semibold text-white hover:bg-green-600"
            >
              Discover markets
            </Link>
          }
        />
      );
    }
    return (
      <EmptyState
        title="Nothing here yet"
        body={
          <>
            <p>
              Trades made through MirrorMarkets by traders you follow will appear here —
              with the market, side, size, and a Solscan link for each one.
            </p>
            {supabaseConfigured() ? null : (
              <p className="mt-1">
                Social features need Supabase configured (see .env.example). On-chain
                trading works without it.
              </p>
            )}
          </>
        }
        action={
          <Link
            href="/discover"
            className="rounded-lg bg-green-500 px-4 py-2.5 text-sm font-semibold text-white hover:bg-green-600"
          >
            Discover markets
          </Link>
        }
      />
    );
  }
  return (
    <ul className="space-y-3">
      {items.map((item) => (
        <li
          key={item.id}
          className={
            freshIds.has(item.id)
              ? "mm-feed-enter rounded-xl border border-slate-500/20 bg-[#0B1220] px-4 py-3.5 transition-colors hover:border-slate-500/40"
              : "rounded-xl border border-slate-500/20 bg-[#0B1220] px-4 py-3.5 transition-colors hover:border-slate-500/40"
          }
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm">
              <Link
                href={`/trader/${item.walletAddress}`}
                className="font-semibold text-slate-100 hover:text-green-300"
              >
                {item.username ?? shortAddress(item.walletAddress)}
              </Link>{" "}
              bought{" "}
              <span
                className={
                  item.side === "yes" ? "font-semibold text-green-400" : "font-semibold text-red-400"
                }
              >
                {item.side.toUpperCase()}
              </span>{" "}
              <span className="tabular font-semibold text-slate-100">
                {formatMusdc(item.amountMicro)}
              </span>{" "}
              on{" "}
              <Link href={`/market/${item.marketId}`} className="font-semibold text-slate-100 hover:text-green-300">
                {item.marketName}
              </Link>
              {item.isCopy ? (
                <span className="ml-2 rounded-full border border-green-400/30 bg-green-400/10 px-2 py-0.5 text-xs text-green-300">
                  copy
                </span>
              ) : null}
            </p>
            <span className="text-xs text-slate-500">
              {new Date(item.createdAt).toLocaleString()}
            </span>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-400">
            {item.priceBps !== null ? (
              <span>
                Price <span className="tabular text-slate-200">{formatPrice(item.priceBps / 10_000)}</span>
              </span>
            ) : null}
            <TxLink signature={item.signature} />
            {showCopyButton && onCopy ? (
              <button
                type="button"
                onClick={() => onCopy(item)}
                className="rounded-lg border border-green-400/40 px-2 py-1 font-semibold text-green-300 transition-all duration-150 hover:bg-green-400/10 active:scale-95"
              >
                Copy this trade
              </button>
            ) : null}
          </div>
        </li>
      ))}
    </ul>
  );
}
