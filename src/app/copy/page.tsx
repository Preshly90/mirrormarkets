"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useMarkets } from "@/hooks/useMarkets";
import { useAuth, getSiwsToken } from "@/hooks/useAuth";
import {
  buildCopySettingsPayload,
  formatMicroAmount,
  parseServerSettingsRow,
  parseTradeAmountInput,
  usableMaxExposureMicro,
  usableMaxPerTradeMicro,
  usableMinTradeMicro,
  validateMaxPerTradeMicro,
  validateMinTradeMicro,
  validLeaderAddress,
} from "@/lib/copy/settings-sync";
import { opportunitiesUrl, useCopyOpportunities, type CopyOpportunity } from "@/hooks/useCopyOpportunities";
import { useWallet } from "@/components/WalletProvider";
import { CopyModal } from "@/components/CopyModal";
import { EmptyState } from "@/components/EmptyState";
import { StatCard } from "@/components/StatCard";
import { DEMO_COPY_PRESET } from "@/lib/predict/constants";
import type { CopySettings } from "@/lib/copy/engine";
import { calcCopyAmount } from "@/lib/copy/engine";
import { formatHumanUsdc, formatMusdc, shortAddress } from "@/lib/utils/format";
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
        // A stale 0 (saved by the old inputs, which wrote 0 when a field
        // was cleared) is not a usable amount — see usable*Micro.
        maxPerTradeMicro: usableMaxPerTradeMicro(parsed.maxPerTradeMicro),
        maxExposureMicro: usableMaxExposureMicro(parsed.maxExposureMicro),
        // A stale 0 (saved by the old input, which wrote 0 when the field
        // was cleared) is not a usable minimum — see usableMinTradeMicro.
        minTradeMicro: usableMinTradeMicro(parsed.minTradeMicro),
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
 * Settings are saved to localStorage immediately and synced to the server
 * (POST /api/copy/settings, SIWS session required) once a leader address is
 * set — the server row is what creates copy opportunities when the leader
 * trades. Without Supabase configured, settings stay local in this browser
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
  // Minimum trade input state. The field is free-typing text committed on
  // blur — its value must NOT be re-derived from settings.minTradeMicro on
  // every keystroke: that destroyed intermediate typing states (typing
  // "2.5" collapsed to "25" because the "." keystroke re-rendered as "2",
  // and clearing the field snapped it to 0, which the server rejects).
  const [minTradeText, setMinTradeText] = useState(() =>
    formatMicroAmount(DEMO_COPY_PRESET.minTradeMicro),
  );
  const [minTradeError, setMinTradeError] = useState<string | null>(null);
  // Max per trade / Max total exposure input state — same free-typing text
  // committed on blur as the Minimum trade field (see its comment above):
  // the old controlled-number pattern destroyed intermediate typing states
  // (typing "5.5" collapsed to "55", clearing snapped to 0, which the
  // server rejects).
  const [maxTradeText, setMaxTradeText] = useState(() =>
    formatMicroAmount(DEMO_COPY_PRESET.maxPerTradeMicro),
  );
  const [maxTradeError, setMaxTradeError] = useState<string | null>(null);
  const [maxExposureText, setMaxExposureText] = useState(() =>
    formatMicroAmount(DEMO_COPY_PRESET.maxExposureMicro),
  );
  const [maxExposureError, setMaxExposureError] = useState<string | null>(null);
  const { authenticated, signIn, signingIn, error: authError } = useAuth();
  const [syncStatus, setSyncStatus] = useState<"idle" | "syncing" | "saved" | "error">("idle");
  // Debounce the server write: sliders and typing fire save() on every change.
  const syncTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Server settings are applied once per (follower, leader) pair — a late
  // GET response must not clobber edits made after it was sent.
  const appliedServerSettings = useRef<Set<string>>(new Set());

  useEffect(
    () => () => {
      if (syncTimer.current) clearTimeout(syncTimer.current);
    },
    [],
  );
  const [leader, setLeader] = useState(leaderParam ?? "");
  // True while the saved leader for this follower is being restored from the
  // server — the field must not look empty on first paint while that fetch
  // is in flight.
  const [leaderLoading, setLeaderLoading] = useState(false);
  const [selected, setSelected] = useState<CopyOpportunity | null>(null);
  const [history, setHistory] = useState<
    { id: string; marketId: number; status: string; createdAt: string; proposed: number }[]
  >([]);

  // Opportunities are read from GET /api/copy/opportunities for the
  // session wallet (SIWS session required; the hook sends the stored
  // session JWT). The hook used to query copy_events directly, but that
  // table's RLS policy needs a Supabase Auth session wallet users never
  // have, so the direct query always returned [].
  const { opportunities, loading: oppsLoading, refresh: refreshOpps } =
    useCopyOpportunities(publicKey ? publicKey.toBase58() : null);

  useEffect(() => {
    setSettings(loadSettings());
  }, []);

  // Keep the Minimum trade text in step with the committed value when it
  // changes from elsewhere (server load, reset to preset). It does not fire
  // while typing — settings only change on commit.
  useEffect(() => {
    setMinTradeText(formatMicroAmount(settings.minTradeMicro));
  }, [settings.minTradeMicro]);

  // Same sync for the Max per trade / Max total exposure texts.
  useEffect(() => {
    setMaxTradeText(formatMicroAmount(settings.maxPerTradeMicro));
  }, [settings.maxPerTradeMicro]);

  useEffect(() => {
    setMaxExposureText(formatMicroAmount(settings.maxExposureMicro));
  }, [settings.maxExposureMicro]);

  // Load the server row for this (follower, leader) pair when one exists —
  // the server is the source of truth once settings have been synced.
  useEffect(() => {
    if (!supabaseConfigured() || !publicKey) return;
    const leaderAddr = validLeaderAddress(leader);
    if (!leaderAddr) return;
    const followerAddr = publicKey.toBase58();
    const key = `${followerAddr}:${leaderAddr}`;
    if (appliedServerSettings.current.has(key)) return;
    // Settings are private to the follower: the route requires a SIWS
    // session and reads only the session wallet's rows.
    const token = getSiwsToken(followerAddr);
    if (!token) return;
    let cancelled = false;
    void fetch(
      `/api/copy/settings?follower=${encodeURIComponent(followerAddr)}&leader=${encodeURIComponent(leaderAddr)}`,
      { headers: { authorization: `Bearer ${token}` } },
    )
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => {
        if (cancelled || !body || !Array.isArray(body.settings) || body.settings.length === 0) {
          return;
        }
        const parsed = parseServerSettingsRow(body.settings[0]);
        if (!parsed) return;
        appliedServerSettings.current.add(key);
        setSettings(parsed);
        try {
          localStorage.setItem(SETTINGS_KEY, JSON.stringify(parsed));
        } catch {
          /* ignore */
        }
        setSyncStatus("saved");
        setSavedNote("Loaded your saved server settings for this leader.");
      })
      .catch(() => {
        /* server read is best-effort; local settings stand */
      });
    return () => {
      cancelled = true;
    };
  }, [publicKey, leader]);

  useEffect(() => {
    if (leaderParam) setLeader(leaderParam);
  }, [leaderParam]);

  // On a plain load (no ?leader=), restore the leader from the most recent
  // saved server settings row for this follower — otherwise the leader field
  // comes back empty while ratio/max persist from local storage.
  const restoredLeader = useRef(false);
  useEffect(() => {
    if (leaderParam || !supabaseConfigured() || !publicKey) return;
    if (restoredLeader.current || validLeaderAddress(leader)) return;
    // Settings are private to the follower: the route requires a SIWS
    // session and reads only the session wallet's rows.
    const token = getSiwsToken(publicKey.toBase58());
    if (!token) return;
    let cancelled = false;
    setLeaderLoading(true);
    void fetch(`/api/copy/settings?follower=${encodeURIComponent(publicKey.toBase58())}`, {
      headers: { authorization: `Bearer ${token}` },
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => {
        if (cancelled || !body || !Array.isArray(body.settings) || body.settings.length === 0) {
          return;
        }
        const rawLeader = (body.settings[0] as { leader_wallet?: unknown }).leader_wallet;
        const addr = typeof rawLeader === "string" ? validLeaderAddress(rawLeader) : null;
        if (!addr) return;
        restoredLeader.current = true;
        setLeader(addr);
      })
      .catch(() => {
        /* best-effort; the leader field stays empty */
      })
      .finally(() => {
        if (!cancelled) setLeaderLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [publicKey, leaderParam, leader]);

  // Copy history — read from the same API route as opportunities (one call
  // per terminal status; the direct copy_events query had the same RLS
  // problem as opportunities — auth.uid() is NULL for wallet users).
  useEffect(() => {
    if (!supabaseConfigured() || !publicKey) return;
    const follower = publicKey.toBase58();
    // History is private to the follower: the route requires a SIWS
    // session and reads only the session wallet's events.
    const token = getSiwsToken(follower);
    if (!token) return;
    let cancelled = false;
    void Promise.all(
      (["executed", "failed", "expired", "rejected"] as const).map((status) =>
        fetch(opportunitiesUrl(follower, status), {
          headers: { authorization: `Bearer ${token}` },
        })
          .then((r) => (r.ok ? r.json() : { opportunities: [] }))
          .catch(() => ({ opportunities: [] })),
      ),
    ).then((pages) => {
      if (cancelled) return;
      const rows = pages
        .flatMap((p) => (p.opportunities ?? []) as { event: { id: string; market_id: number; status: string; created_at: string; proposed_amount_micro: number } }[])
        .map((o) => ({
          id: o.event.id,
          marketId: o.event.market_id,
          status: o.event.status,
          createdAt: o.event.created_at,
          proposed: o.event.proposed_amount_micro,
        }))
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
        .slice(0, 25);
      setHistory(rows);
    });
    return () => {
      cancelled = true;
    };
  }, [publicKey]);

  /** POST the settings to the server. Local storage is the cache/fallback;
   * the server row is what /api/trades/record reads to create copy
   * opportunities when the leader trades. Returns true on a server save. */
  const syncToServer = useCallback(
    async (next: CopySettings, leaderAddr: string): Promise<boolean> => {
      const followerAddr = publicKey?.toBase58();
      if (!followerAddr) return false;
      const token = getSiwsToken(followerAddr);
      if (!token) {
        setSyncStatus("error");
        setSavedNote(
          "Saved locally — sign in with your wallet to sync these settings to the server.",
        );
        return false;
      }
      setSyncStatus("syncing");
      setSavedNote("Saving to server…");
      try {
        const res = await fetch("/api/copy/settings", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(buildCopySettingsPayload(followerAddr, leaderAddr, next)),
        });
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        if (!res.ok) {
          setSyncStatus("error");
          setSavedNote(
            res.status === 401
              ? "Saved locally — your sign-in expired. Sign in again with your wallet, then save."
              : `Saved locally — the server rejected the settings: ${body.error ?? res.statusText}`,
          );
          return false;
        }
        setSyncStatus("saved");
        setSavedNote(
          "Saved to the server — when this leader trades, a copy opportunity will be created for you.",
        );
        return true;
      } catch (e) {
        setSyncStatus("error");
        setSavedNote(`Saved locally — server sync failed: ${(e as Error).message}`);
        return false;
      }
    },
    [publicKey],
  );

  function save(next: CopySettings) {
    setSettings(next);
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
    } catch {
      /* ignore */
    }
    if (!supabaseConfigured()) {
      setSyncStatus("idle");
      setSavedNote("Saved locally in this browser. Server sync needs Supabase configured.");
      return;
    }
    const leaderAddr = validLeaderAddress(leader);
    if (!leaderAddr) {
      setSyncStatus("idle");
      setSavedNote(
        "Saved locally — enter a leader wallet address to sync these settings to the server.",
      );
      return;
    }
    if (!getSiwsToken(publicKey?.toBase58() ?? null)) {
      setSyncStatus("idle");
      setSavedNote(
        "Saved locally — sign in with your wallet to sync these settings to the server.",
      );
      return;
    }
    // Local copy is already stored above; the server write is debounced.
    setSyncStatus("syncing");
    setSavedNote("Saving to server…");
    if (syncTimer.current) clearTimeout(syncTimer.current);
    syncTimer.current = setTimeout(() => void syncToServer(next, leaderAddr), 800);
  }

  /** Commit the Minimum trade text on blur/Enter: parse it, reject 0 or an
   * amount above the max per trade with an on-page message, otherwise save
   * it (localStorage immediately, server via the debounced sync in save()).
   * The server only accepts positive integer micro-units, so the field's
   * minimum is the smallest positive amount (1 micro-unit = 0.000001
   * mUSDC) — 0 is never sent. */
  function commitMinTrade() {
    const parsed = parseTradeAmountInput(minTradeText);
    if (parsed === null) {
      setMinTradeError("Minimum trade must be more than 0 mUSDC.");
      setMinTradeText(formatMicroAmount(settings.minTradeMicro));
      return;
    }
    const error = validateMinTradeMicro(parsed, settings.maxPerTradeMicro);
    if (error) {
      setMinTradeError(error);
      return;
    }
    setMinTradeError(null);
    setMinTradeText(formatMicroAmount(parsed));
    if (parsed !== settings.minTradeMicro) {
      save({ ...settings, minTradeMicro: parsed });
    }
  }

  /** Commit the Max per trade text on blur/Enter: parse it, reject 0 or an
   * amount below the minimum trade with an on-page message, otherwise save
   * it. Same pattern as commitMinTrade — the server only accepts positive
   * integer micro-units, so 0 is never sent. */
  function commitMaxTrade() {
    const parsed = parseTradeAmountInput(maxTradeText);
    if (parsed === null) {
      setMaxTradeError("Max per trade must be more than 0 mUSDC.");
      setMaxTradeText(formatMicroAmount(settings.maxPerTradeMicro));
      return;
    }
    const error = validateMaxPerTradeMicro(parsed, settings.minTradeMicro);
    if (error) {
      setMaxTradeError(error);
      return;
    }
    setMaxTradeError(null);
    setMaxTradeText(formatMicroAmount(parsed));
    if (parsed !== settings.maxPerTradeMicro) {
      save({ ...settings, maxPerTradeMicro: parsed });
    }
  }

  /** Commit the Max total exposure text on blur/Enter: parse it, reject 0
   * with an on-page message, otherwise save it. No cross-field rule applies
   * — the server enforces only that the exposure is a positive integer. */
  function commitMaxExposure() {
    const parsed = parseTradeAmountInput(maxExposureText);
    if (parsed === null) {
      setMaxExposureError("Max total exposure must be more than 0 mUSDC.");
      setMaxExposureText(formatMicroAmount(settings.maxExposureMicro));
      return;
    }
    setMaxExposureError(null);
    setMaxExposureText(formatMicroAmount(parsed));
    if (parsed !== settings.maxExposureMicro) {
      save({ ...settings, maxExposureMicro: parsed });
    }
  }

  /** Immediate server save (the "Save to server" button). */
  function saveToServerNow() {
    const leaderAddr = validLeaderAddress(leader);
    if (!leaderAddr) {
      setSavedNote("Enter a leader wallet address first — settings are stored per leader.");
      return;
    }
    if (syncTimer.current) clearTimeout(syncTimer.current);
    void syncToServer(settings, leaderAddr);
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
        <h1 className="text-3xl font-bold tracking-tight text-slate-50">Copy trading</h1>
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
      <section className="rounded-2xl border border-slate-500/20 bg-[#0B1220] p-5 sm:p-6">
        <h2 className="text-lg font-semibold tracking-tight text-slate-100">Copy settings</h2>
        <label htmlFor="copy-leader" className="mt-4 block text-sm text-slate-400">
          Leader wallet address
        </label>
        <input
          id="copy-leader"
          value={leader}
          onChange={(e) => setLeader(e.target.value)}
          placeholder="Paste a trader's wallet address, or open Copy Trader from their profile"
          className="mt-1 w-full rounded-lg border border-slate-500/30 bg-[#151D32] px-3 py-2.5 font-mono text-sm text-slate-100 placeholder:text-slate-500"
        />
        {leaderLoading ? (
          <p className="mt-1 text-xs text-slate-400">Loading your saved leader…</p>
        ) : null}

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
                "mt-2 min-h-[44px] rounded-lg border px-4 py-2 text-sm font-semibold",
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
              min={0.000001}
              step={0.5}
              value={maxTradeText}
              onChange={(e) => {
                setMaxTradeText(e.target.value);
                if (maxTradeError) setMaxTradeError(null);
              }}
              onBlur={commitMaxTrade}
              onKeyDown={(e) => {
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              }}
              className="mt-1 w-full rounded-lg border border-slate-500/30 bg-[#151D32] px-3 py-2.5 text-slate-100"
            />
            {maxTradeError ? (
              <p className="mt-1 text-xs text-amber-300">{maxTradeError}</p>
            ) : (
              <p className="mt-1 text-xs text-slate-500">
                Each copy is capped at this amount. Smallest allowed is 0.000001 mUSDC.
              </p>
            )}
          </div>
          <div>
            <label htmlFor="copy-max-exposure" className="block text-sm text-slate-400">
              Max total exposure (mUSDC)
            </label>
            <input
              id="copy-max-exposure"
              type="number"
              min={0.000001}
              step={1}
              value={maxExposureText}
              onChange={(e) => {
                setMaxExposureText(e.target.value);
                if (maxExposureError) setMaxExposureError(null);
              }}
              onBlur={commitMaxExposure}
              onKeyDown={(e) => {
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              }}
              className="mt-1 w-full rounded-lg border border-slate-500/30 bg-[#151D32] px-3 py-2.5 text-slate-100"
            />
            {maxExposureError ? (
              <p className="mt-1 text-xs text-amber-300">{maxExposureError}</p>
            ) : (
              <p className="mt-1 text-xs text-slate-500">
                Total open copy exposure is capped at this amount. Smallest allowed is 0.000001 mUSDC.
              </p>
            )}
          </div>
          <div>
            <label htmlFor="copy-min-trade" className="block text-sm text-slate-400">
              Minimum trade (mUSDC)
            </label>
            <input
              id="copy-min-trade"
              type="number"
              min={0.000001}
              step={0.1}
              value={minTradeText}
              onChange={(e) => {
                setMinTradeText(e.target.value);
                if (minTradeError) setMinTradeError(null);
              }}
              onBlur={commitMinTrade}
              onKeyDown={(e) => {
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              }}
              className="mt-1 w-full rounded-lg border border-slate-500/30 bg-[#151D32] px-3 py-2.5 text-slate-100"
            />
            {minTradeError ? (
              <p className="mt-1 text-xs text-amber-300">{minTradeError}</p>
            ) : (
              <p className="mt-1 text-xs text-slate-500">
                Copies smaller than this are skipped. Smallest allowed is 0.000001 mUSDC.
              </p>
            )}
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
              className="mt-1 w-full rounded-lg border border-slate-500/30 bg-[#151D32] px-3 py-2.5 text-slate-100"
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
            className="rounded-lg border border-slate-500/30 px-3 py-2 text-sm text-slate-200 hover:border-green-400/50 hover:text-green-300"
          >
            Reset to demo preset (50% / 5 / 25 / Crypto / manual)
          </button>
          {supabaseConfigured() ? (
            <>
              <button
                type="button"
                onClick={saveToServerNow}
                disabled={!validLeaderAddress(leader) || syncStatus === "syncing"}
                title={
                  validLeaderAddress(leader)
                    ? "Save these settings to the server for this leader"
                    : "Enter a leader wallet address first"
                }
                className="rounded-lg bg-green-500 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50 hover:bg-green-600"
              >
                {syncStatus === "syncing" ? "Saving…" : "Save to server"}
              </button>
              {!authenticated ? (
                <button
                  type="button"
                  onClick={() => void signIn()}
                  disabled={signingIn}
                  className="rounded-lg border border-slate-500/30 px-3 py-2 text-sm text-slate-200 hover:border-green-400/50 disabled:opacity-50"
                >
                  {signingIn ? "Signing in…" : "Sign in with wallet"}
                </button>
              ) : null}
            </>
          ) : null}
          {savedNote ? (
            <span
              className={syncStatus === "error" ? "text-sm text-amber-300" : "text-sm text-green-300"}
            >
              {savedNote}
            </span>
          ) : null}
        </div>
        {authError ? <p className="mt-2 text-sm text-red-300">{authError}</p> : null}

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
          <h2 className="text-lg font-bold tracking-tight text-slate-50">Pending copy opportunities</h2>
          <button
            type="button"
            onClick={() => void refreshOpps()}
            className="rounded-lg border border-slate-500/30 px-3 py-2 text-sm text-slate-200 hover:border-green-400/50"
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
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-500/20 bg-[#0B1220] px-4 py-3.5"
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
                    className="rounded-lg bg-green-500 px-4 py-2.5 font-semibold text-white hover:bg-green-600"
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
        <h2 className="text-lg font-bold tracking-tight text-slate-50">Copy history</h2>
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
                  className="flex flex-wrap justify-between gap-2 rounded-xl border border-slate-500/20 bg-[#0B1220] px-4 py-3.5 text-sm"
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
