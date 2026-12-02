"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useMarkets } from "@/hooks/useMarkets";
import { useCopyOpportunities, type CopyOpportunity } from "@/hooks/useCopyOpportunities";
import { useWallet } from "@/components/WalletProvider";
import { CopyModal } from "@/components/CopyModal";
import { EmptyState } from "@/components/EmptyState";
import { StatCard } from "@/components/StatCard";
import { DEMO_COPY_PRESET } from "@/lib/predict/constants";
import type { CopySettings } from "@/lib/copy/engine";
import { calcCopyAmount } from "@/lib/copy/engine";
import { formatHumanUsdc, formatMusdc, shortAddress } from "@/lib/utils/format";
import { getSupabase } from "@/lib/supabase/client";
import { supabaseConfigured } from "@/lib/config";
import { cn } from "@/lib/utils/cn";

const SETTINGS_KEY = "mirror-copy-settings";

function loadSettings(): CopySettings {
  try {
    const saved = localStorage.getItem(SETTINGS_KEY);
    if (saved) {
      const parsed = JSON.parse(saved) as Partial<CopySettings>;
      return {
        copyRatioBps: parsed.copyRatioBps ?? DEMO_COPY_PRESET.copyRatioBps,
        maxPerTradeMicro: parsed.maxPerTradeMicro ?? DEMO_COPY_PRESET.maxPerTradeMicro,
        maxExposureMicro: parsed.maxExposureMicro ?? DEMO_COPY_PRESET.maxExposureMicro,
        minTradeMicro: parsed.minTradeMicro ?? DEMO_COPY_PRESET.minTradeMicro,
        categories: parsed.categories ?? [...DEMO_COPY_PRESET.categories],
        enabled: parsed.enabled ?? true,
      };
    }
  } catch {
    /* fall through to preset */
  }
  return {
    copyRatioBps: DEMO_COPY_PRESET.copyRatioBps,
    maxPerTradeMicro: DEMO_COPY_PRESET.maxPerTradeMicro,
    maxExposureMicro: DEMO_COPY_PRESET.maxExposureMicro,
    minTradeMicro: DEMO_COPY_PRESET.minTradeMicro,
    categories: [...DEMO_COPY_PRESET.categories],
    enabled: true,
  };
}

/**
 * Copy trading — settings per followed trader, pending opportunities with
 * Copy buttons, and copy history.
 *
 * Manual approval only: an opportunity never executes without the follower
 * signing it in the CopyModal. Settings default to the demo preset
 * (50% / 5 mUSDC max per trade / 25 mUSDC max exposure / Crypto / manual).
 * Without Supabase configured, settings are stored locally in this browser
 * and opportunities/history are unavailable — the page says so plainly.
 */
function CopyPageInner() {
  const searchParams = useSearchParams();
  const leaderParam = searchParams.get("leader");
  const { publicKey, balances } = useWallet();
  const { markets } = useMarkets();
  const [settings, setSettings] = useState<CopySettings>(() => ({
    copyRatioBps: DEMO_COPY_PRESET.copyRatioBps,
    maxPerTradeMicro: DEMO_COPY_PRESET.maxPerTradeMicro,
    maxExposureMicro: DEMO_COPY_PRESET.maxExposureMicro,
    minTradeMicro: DEMO_COPY_PRESET.minTradeMicro,
    categories: [...DEMO_COPY_PRESET.categories],
    enabled: true,
  }));
  const [savedNote, setSavedNote] = useState<string | null>(null);
  const [leader, setLeader] = useState(leaderParam ?? "");
  const [selected, setSelected] = useState<CopyOpportunity | null>(null);
  const [followerId, setFollowerId] = useState<string | null>(null);
  const [history, setHistory] = useState<
    { id: string; marketId: number; status: string; createdAt: string; proposed: number }[]
  >([]);

  // Copy opportunities are keyed by the follower's profile UUID, so resolve
  // it from the active wallet address (null until Supabase is configured and
  // the wallet has a profile — the list then honestly stays empty).
  const { opportunities, loading: oppsLoading, refresh: refreshOpps } =
    useCopyOpportunities(followerId);

  useEffect(() => {
    setFollowerId(null);
    if (!supabaseConfigured() || !publicKey) return;
    const sb = getSupabase();
    if (!sb) return;
    void sb
      .from("profiles")
      .select("id")
      .eq("wallet_address", publicKey.toBase58())
      .maybeSingle()
      .then(({ data }) => setFollowerId(data?.id ?? null));
  }, [publicKey]);

  useEffect(() => {
    setSettings(loadSettings());
  }, []);

  useEffect(() => {
    if (leaderParam) setLeader(leaderParam);
  }, [leaderParam]);

  useEffect(() => {
    if (!supabaseConfigured() || !publicKey) return;
    const sb = getSupabase();
    if (!sb) return;
    void sb
      .from("copy_events")
      .select("id, market_id, status, created_at, proposed_amount_micro")
      // No wallet filter: copy_events has no follower_wallet column, and RLS
      // already restricts reads to the follower's and leader's own events.
      .order("created_at", { ascending: false })
      .limit(25)
      .then(({ data }) =>
        setHistory(
          (data ?? []).map((r) => ({
            id: r.id,
            marketId: r.market_id,
            status: r.status,
            createdAt: r.created_at,
            proposed: r.proposed_amount_micro,
          })),
        ),
      );
  }, [publicKey]);

  function save(next: CopySettings) {
    setSettings(next);
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
    } catch {
      /* ignore */
    }
    setSavedNote(
      supabaseConfigured()
        ? "Saved locally in this browser. Server sync needs a signed-in Supabase session."
        : "Saved locally in this browser. Server sync needs Supabase configured.",
    );
  }

  const selectedMarket = useMemo(
    () =>
      selected
        ? (markets.find((m) => m.marketId === selected.marketId) ?? null)
        : null,
    [selected, markets],
  );

  // Demo preview: what a copy of a 10 mUSDC leader trade would size to.
  const demoPreview = calcCopyAmount(
    10_000_000,
    settings,
    0, // current exposure unknown without the indexer; preview assumes 0
  );

  const ratioPct = Math.round((settings.copyRatioBps / 10000) * 100);

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-bold text-slate-50">Copy trading</h1>
        <p className="mt-1 max-w-2xl text-sm leading-relaxed text-slate-400">
          When a trader you follow trades, you get a copy opportunity sized by your
          settings below. Every copy is manual: you review a fresh quote and sign it
          with your own wallet. Nothing is copied automatically, no server holds a
          wallet, and no funds ever move between wallets.
        </p>
      </div>

      {!supabaseConfigured() ? (
        <div className="rounded-lg border border-amber-400/30 bg-amber-400/5 px-4 py-3 text-sm leading-relaxed text-amber-100/90">
          Supabase is not configured, so live copy opportunities and copy history are
          unavailable and settings are stored locally in this browser only. On-chain
          trading and the copy-approval flow still work once an opportunity exists.
        </div>
      ) : null}

      {/* Settings */}
      <section className="rounded-xl border border-slate-500/20 bg-[#0B1220] p-5">
        <h2 className="text-lg font-semibold text-slate-100">Copy settings</h2>
        <label htmlFor="copy-leader" className="mt-4 block text-sm text-slate-400">
          Leader wallet address
        </label>
        <input
          id="copy-leader"
          value={leader}
          onChange={(e) => setLeader(e.target.value)}
          placeholder="Paste a trader's wallet address, or open Copy Trader from their profile"
          className="mt-1 w-full rounded-md border border-slate-500/30 bg-[#151D32] px-3 py-2 font-mono text-sm text-slate-100 placeholder:text-slate-500"
        />

        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="copy-ratio" className="block text-sm text-slate-400">
              Copy ratio — {ratioPct}%
            </label>
            <input
              id="copy-ratio"
              type="range"
              min={0}
              max={100}
              step={5}
              value={ratioPct}
              onChange={(e) =>
                save({ ...settings, copyRatioBps: Number(e.target.value) * 100 })
              }
              className="mt-2 w-full"
            />
            <p className="text-xs text-slate-500">
              Each copy is {ratioPct}% of the leader&apos;s trade size, before caps.
            </p>
          </div>
          <div>
            <label htmlFor="copy-enabled" className="block text-sm text-slate-400">
              Copying
            </label>
            <button
              id="copy-enabled"
              type="button"
              onClick={() => save({ ...settings, enabled: !settings.enabled })}
              className={cn(
                "mt-2 rounded-md border px-4 py-2 text-sm font-semibold",
                settings.enabled
                  ? "border-green-400/50 bg-green-400/10 text-green-300"
                  : "border-slate-500/30 text-slate-300",
              )}
            >
              {settings.enabled ? "Enabled" : "Disabled"}
            </button>
          </div>
          <div>
            <label htmlFor="copy-max-trade" className="block text-sm text-slate-400">
              Max per trade (mUSDC)
            </label>
            <input
              id="copy-max-trade"
              type="number"
              min={0}
              step={0.5}
              value={settings.maxPerTradeMicro / 1_000_000}
              onChange={(e) =>
                save({
                  ...settings,
                  maxPerTradeMicro: Math.max(0, Math.round(Number(e.target.value) * 1_000_000)),
                })
              }
              className="mt-1 w-full rounded-md border border-slate-500/30 bg-[#151D32] px-3 py-2 text-slate-100"
            />
          </div>
          <div>
            <label htmlFor="copy-max-exposure" className="block text-sm text-slate-400">
              Max total exposure (mUSDC)
            </label>
            <input
              id="copy-max-exposure"
              type="number"
              min={0}
              step={1}
              value={settings.maxExposureMicro / 1_000_000}
              onChange={(e) =>
                save({
                  ...settings,
                  maxExposureMicro: Math.max(0, Math.round(Number(e.target.value) * 1_000_000)),
                })
              }
              className="mt-1 w-full rounded-md border border-slate-500/30 bg-[#151D32] px-3 py-2 text-slate-100"
            />
          </div>
          <div>
            <label htmlFor="copy-min-trade" className="block text-sm text-slate-400">
              Minimum trade (mUSDC)
            </label>
            <input
              id="copy-min-trade"
              type="number"
              min={0}
              step={0.1}
              value={settings.minTradeMicro / 1_000_000}
              onChange={(e) =>
                save({
                  ...settings,
                  minTradeMicro: Math.max(0, Math.round(Number(e.target.value) * 1_000_000)),
                })
              }
              className="mt-1 w-full rounded-md border border-slate-500/30 bg-[#151D32] px-3 py-2 text-slate-100"
            />
          </div>
          <div>
            <label htmlFor="copy-categories" className="block text-sm text-slate-400">
              Categories (comma-separated)
            </label>
            <input
              id="copy-categories"
              value={settings.categories.join(", ")}
              onChange={(e) =>
                save({
                  ...settings,
                  categories: e.target.value.split(",").map((s) => s.trim()).filter(Boolean),
                })
              }
              className="mt-1 w-full rounded-md border border-slate-500/30 bg-[#151D32] px-3 py-2 text-slate-100"
            />
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() =>
              save({
                copyRatioBps: DEMO_COPY_PRESET.copyRatioBps,
                maxPerTradeMicro: DEMO_COPY_PRESET.maxPerTradeMicro,
                maxExposureMicro: DEMO_COPY_PRESET.maxExposureMicro,
                minTradeMicro: DEMO_COPY_PRESET.minTradeMicro,
                categories: [...DEMO_COPY_PRESET.categories],
                enabled: true,
              })
            }
            className="rounded-md border border-slate-500/30 px-3 py-1.5 text-sm text-slate-200 hover:border-green-400/50 hover:text-green-300"
          >
            Reset to demo preset (50% / 5 / 25 / Crypto / manual)
          </button>
          {savedNote ? <span className="text-sm text-green-300">{savedNote}</span> : null}
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          <StatCard
            label="Copy formula"
            value={`min(leader × ${ratioPct}%, max/trade, remaining exposure)`}
            sub="Copy amount = min(leaderAmount × ratio, maxPerTrade, remainingExposure)"
          />
          <StatCard
            label="Example: 10 mUSDC leader trade"
            value={formatMusdc(demoPreview)}
            sub="Preview at 0 current exposure, using your settings above"
          />
          <StatCard
            label="Your mUSDC balance"
            value={balances ? formatHumanUsdc(balances.usdc) : "—"}
            sub="Copies are rejected when the size exceeds this balance"
          />
        </div>
      </section>

      {/* Pending opportunities */}
      <section>
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-lg font-bold text-slate-50">Pending copy opportunities</h2>
          <button
            type="button"
            onClick={() => void refreshOpps()}
            className="rounded-md border border-slate-500/30 px-3 py-1.5 text-sm text-slate-200 hover:border-green-400/50"
          >
            Refresh
          </button>
        </div>
        <div className="mt-4">
          {oppsLoading ? (
            <p className="text-sm text-slate-400">Loading opportunities…</p>
          ) : opportunities.length === 0 ? (
            <EmptyState
              title="No pending copy opportunities"
              body={
                <p>
                  When a trader you follow makes a trade, an opportunity appears here with
                  the leader, market, and proposed size — and a Copy button that opens the
                  approval flow. Opportunities are created server-side when the leader&apos;s
                  trade is recorded (Supabase required).
                </p>
              }
            />
          ) : (
            <ul className="space-y-3">
              {opportunities.map((opp) => (
                <li
                  key={opp.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-500/20 bg-[#0B1220] px-4 py-3"
                >
                  <div className="text-sm">
                    <p className="font-semibold text-slate-100">
                      {opp.leaderUsername ?? shortAddress(opp.leaderWallet)} bought{" "}
                      <span className={opp.side === "yes" ? "text-green-400" : "text-red-400"}>
                        {opp.side.toUpperCase()}
                      </span>{" "}
                      {formatMusdc(opp.leaderAmountMicro)} on {opp.marketName}
                    </p>
                    <p className="mt-1 text-slate-400">
                      Proposed copy:{" "}
                      <span className="tabular font-semibold text-slate-100">
                        {formatMusdc(opp.proposedAmountMicro)}
                      </span>{" "}
                      · {new Date(opp.createdAt).toLocaleString()}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelected(opp)}
                    className="rounded-md bg-green-500 px-4 py-2 font-semibold text-white hover:bg-green-600"
                  >
                    Review & copy
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      {/* History */}
      <section>
        <h2 className="text-lg font-bold text-slate-50">Copy history</h2>
        <div className="mt-4">
          {history.length === 0 ? (
            <EmptyState
              title="No copy history yet"
              body={<p>Executed, failed, expired and rejected copies will be listed here with their status.</p>}
            />
          ) : (
            <ul className="space-y-2">
              {history.map((h) => (
                <li
                  key={h.id}
                  className="flex flex-wrap justify-between gap-2 rounded-lg border border-slate-500/20 bg-[#0B1220] px-4 py-3 text-sm"
                >
                  <span className="text-slate-200">
                    Market #{h.marketId} · {formatMusdc(h.proposed)}
                  </span>
                  <span className="capitalize text-slate-400">{h.status}</span>
                  <span className="text-slate-500">{new Date(h.createdAt).toLocaleString()}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      {selected ? (
        <CopyModal
          open
          onClose={() => setSelected(null)}
          opportunity={selected}
          market={selectedMarket}
          settings={settings}
          currentExposureMicro={0}
          onExecuted={() => void refreshOpps()}
        />
      ) : null}
    </div>
  );
}

export default function CopyPage() {
  return (
    <Suspense fallback={<p className="text-sm text-slate-400">Loading copy trading…</p>}>
      <CopyPageInner />
    </Suspense>
  );
}
