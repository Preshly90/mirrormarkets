"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useMarkets } from "@/hooks/useMarkets";
import { MarketCard } from "@/components/MarketCard";
import { EmptyState } from "@/components/EmptyState";
import { getSupabase } from "@/lib/supabase/client";
import { cn } from "@/lib/utils/cn";

type Tab = "trending" | "active" | "resolved";

const CATEGORIES = ["All", "Crypto", "Sports", "Politics", "Tech", "Other"];

export default function DiscoverPage() {
  const { markets, loading, error, updatedAt, refresh } = useMarkets();
  const [tab, setTab] = useState<Tab>("trending");
  const [category, setCategory] = useState("All");
  const [query, setQuery] = useState("");
  const [oracleIds, setOracleIds] = useState<Set<number>>(new Set());

  // Oracle markets are indexed in public.oracle_markets by the sync-oracle
  // route; creator-resolved markets never appear there.
  useEffect(() => {
    const sb = getSupabase();
    if (!sb) return;
    let cancelled = false;
    void sb
      .from("oracle_markets")
      .select("market_id")
      .then(
        ({ data }) => {
          if (!cancelled && data) setOracleIds(new Set(data.map((r) => r.market_id)));
        },
        () => {
          /* cache unavailable — cards fall back to "creator resolves" */
        },
      );
    return () => {
      cancelled = true;
    };
  }, []);

  const filtered = useMemo(() => {
    let list = markets;
    if (tab === "active") list = list.filter((m) => m.status === "active");
    if (tab === "resolved") list = list.filter((m) => m.status === "resolved");
    if (tab === "trending") {
      list = list.filter((m) => m.status === "active");
      list = [...list].sort((a, b) => b.liquidityMicro - a.liquidityMicro);
    }
    if (tab === "active") list = [...list].sort((a, b) => a.endTs - b.endTs);
    if (tab === "resolved") list = [...list].sort((a, b) => b.endTs - a.endTs);
    if (category !== "All") list = list.filter((m) => m.category === category);
    if (query.trim()) {
      list = list.filter((m) => m.name.toLowerCase().includes(query.trim().toLowerCase()));
    }
    return list;
  }, [markets, tab, category, query]);

  const counts = useMemo(
    () => ({
      trending: markets.filter((m) => m.status === "active").length,
      active: markets.filter((m) => m.status === "active").length,
      resolved: markets.filter((m) => m.status === "resolved").length,
      expired: markets.filter((m) => m.status === "expired").length,
    }),
    [markets],
  );

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-3xl font-bold tracking-tight text-slate-50">Discover markets</h1>
        <p className="mt-1 max-w-2xl text-sm leading-relaxed text-slate-400">
          Live PREDICT pm-AMM markets on Solana Devnet. Probabilities come from the AMM&apos;s
          current reserves; liquidity is the pool value (not volume — volume is not
          on-chain). Markets refresh every 15 seconds.{" "}
          <Link href="/create-oracle" className="font-semibold text-green-400 hover:text-green-300">
            Create an oracle-settled market →
          </Link>
        </p>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-2">
        {(
          [
            { id: "trending", label: `Trending (${counts.trending})` },
            { id: "active", label: `Active (${counts.active})` },
            { id: "resolved", label: `Recently resolved (${counts.resolved})` },
          ] as { id: Tab; label: string }[]
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={cn(
              "min-h-[40px] rounded-full border px-4 py-2 text-sm font-medium",
              tab === t.id
                ? "border-green-400 bg-green-400/15 text-green-300"
                : "border-slate-500/30 text-slate-300 hover:border-green-400/50",
            )}
          >
            {t.label}
          </button>
        ))}
        <span className="ml-auto self-center text-xs text-slate-500">
          {counts.expired} expired (awaiting resolution) · updated{" "}
          {updatedAt ? new Date(updatedAt).toLocaleTimeString() : "—"}
        </span>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap gap-3">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search markets…"
          className="min-w-56 flex-1 rounded-lg border border-slate-500/30 bg-[#0B1220] px-3 py-2.5 text-sm text-slate-100 placeholder:text-slate-500"
        />
        <select
          value={category}
          onChange={(e) => setCategory(e.target.value)}
          className="rounded-lg border border-slate-500/30 bg-[#0B1220] px-3 py-2.5 text-sm text-slate-100"
        >
          {CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {c === "All" ? "All categories" : c}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={() => void refresh()}
          className="rounded-lg border border-slate-500/30 px-4 py-2.5 text-sm text-slate-200 hover:border-green-400/50 hover:text-green-300"
        >
          Refresh now
        </button>
      </div>

      {loading && markets.length === 0 ? (
        <p className="text-sm text-slate-400">Loading live markets from Devnet…</p>
      ) : error && markets.length === 0 ? (
        <EmptyState
          title="Could not load markets"
          body={<p>{error}</p>}
          action={
            <button
              type="button"
              onClick={() => void refresh()}
              className="rounded-lg bg-green-500 px-4 py-2.5 text-sm font-semibold text-white hover:bg-green-600"
            >
              Retry
            </button>
          }
        />
      ) : filtered.length === 0 ? (
        <EmptyState
          title={
            tab === "resolved"
              ? "No resolved markets yet"
              : "No markets match these filters"
          }
          body={
            <p>
              {tab === "resolved"
                ? "Resolved markets will appear here once markets close and are resolved (creator-resolved markets by their creator; oracle markets by Pyth price)."
                : "Try a different category or search term, or switch tabs."}
            </p>
          }
        />
      ) : (
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {filtered.map((m) => (
            <MarketCard key={m.pda.toBase58()} market={m} isOracle={oracleIds.has(m.marketId)} />
          ))}
        </div>
      )}
    </div>
  );
}
