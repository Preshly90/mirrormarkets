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
 */
export function FeedList({
  items,
  loading,
  showCopyButton = false,
  onCopy,
}: {
  items: FeedItem[];
  loading?: boolean;
  showCopyButton?: boolean;
  onCopy?: (item: FeedItem) => void;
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
    return <p className="text-sm text-slate-400">Loading activity…</p>;
  }
  if (items.length === 0) {
    return (
      <EmptyState
        title="No activity yet"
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
