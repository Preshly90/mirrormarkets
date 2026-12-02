"use client";

import { useEffect, useState } from "react";
import { useWallet } from "@/components/WalletProvider";
import { DEMO_WALLETS } from "@/lib/wallet/demo-wallets";
import { TraderCard, type TraderCardData } from "@/components/TraderCard";
import { EmptyState } from "@/components/EmptyState";
import { getSupabase } from "@/lib/supabase/client";
import { supabaseConfigured } from "@/lib/config";

/**
 * Traders directory. When Supabase is configured, profiles come from the
 * profiles table. Otherwise the three demo wallets are shown as ILLUSTRATIVE
 * demo profiles — their on-chain history (once they trade) is real, but no
 * stats are invented for them.
 */
export default function TradersPage() {
  const { publicKey, switchWallet, identity, isExternal } = useWallet();
  const [profiles, setProfiles] = useState<TraderCardData[] | null>(null);
  const [loadingProfiles, setLoadingProfiles] = useState(false);

  useEffect(() => {
    if (!supabaseConfigured()) return;
    const sb = getSupabase();
    if (!sb) return;
    setLoadingProfiles(true);
    void sb
      .from("profiles")
      .select("wallet_address, username, display_name, bio")
      .order("created_at", { ascending: false })
      .limit(50)
      .then(({ data, error }) => {
        if (error) {
          setProfiles(null);
        } else {
          setProfiles(
            (data ?? []).map((p) => ({
              address: p.wallet_address,
              label: p.username ?? p.display_name ?? p.wallet_address.slice(0, 8),
              role: p.bio ?? "Forecaster",
              href: `/trader/${p.wallet_address}`,
            })),
          );
        }
        setLoadingProfiles(false);
      });
  }, []);

  const demoCards: TraderCardData[] = DEMO_WALLETS.map((w) => ({
    address: null,
    label: w.label,
    role: w.role,
    illustrative: true,
  }));

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-3xl font-bold tracking-tight text-slate-50">Traders</h1>
        <p className="mt-1 max-w-2xl text-sm leading-relaxed text-slate-400">
          Forecasters ranked by verified on-chain results — never by self-reported claims.
          Accuracy counts resolved markets only, and needs at least 5 resolved predictions
          to be meaningful.
        </p>
      </div>

      {!supabaseConfigured() ? (
        <div className="rounded-xl border border-amber-400/30 bg-amber-400/5 px-4 py-3 text-sm leading-relaxed text-amber-100/90">
          Social profiles need Supabase configured (see .env.example) — until then, the
          three demo wallets below are shown as illustrative profiles. Switch to a demo
          wallet in the bar above to see its address and trade from it.
        </div>
      ) : null}

      {supabaseConfigured() && loadingProfiles ? (
        <p className="text-sm text-slate-400">Loading traders…</p>
      ) : profiles && profiles.length > 0 ? (
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {profiles.map((p) => (
            <TraderCard key={p.address} trader={p} />
          ))}
        </div>
      ) : supabaseConfigured() ? (
        <EmptyState
          title="No trader profiles yet"
          body={<p>No profiles have been created. Trade from a wallet, then sign in to create one.</p>}
        />
      ) : (
        <>
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {demoCards.map((t) => (
              <TraderCard key={t.label} trader={t} />
            ))}
          </div>
          <div className="rounded-2xl border border-slate-500/20 bg-[#0B1220] p-5 sm:p-6">
            <h2 className="font-semibold tracking-tight text-slate-100">Open a demo trader&apos;s profile</h2>
            <p className="mt-1 text-sm text-slate-400">
              Demo wallets are provisioned per browser. Switch to one, then open its profile
              with your live address and balances.
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              {DEMO_WALLETS.map((w) => (
                <button
                  key={w.id}
                  type="button"
                  onClick={() => switchWallet(w.id)}
                  disabled={isExternal}
                  title={
                    isExternal
                      ? "Disconnect your connected wallet (top right) to switch demo wallets"
                      : undefined
                  }
                  className="min-h-[40px] rounded-lg border border-slate-500/30 px-3 py-2 text-sm text-slate-200 hover:border-green-400/50 hover:text-green-300 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Switch to {w.label}
                  {identity.id === w.id ? " ✓" : ""}
                </button>
              ))}
            </div>
            {publicKey ? (
              <p className="mt-3 text-sm text-slate-300">
                Active wallet:{" "}
                <a
                  href={`/trader/${publicKey.toBase58()}`}
                  className="font-semibold text-green-400 hover:text-green-300"
                >
                  Open {identity.label}&apos;s profile →
                </a>
              </p>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}
