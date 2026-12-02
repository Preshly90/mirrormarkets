"use client";

import { useState } from "react";
import Link from "next/link";
import { useMarkets } from "@/hooks/useMarkets";
import { useFeed } from "@/hooks/useFeed";
import { useWallet } from "@/components/WalletProvider";
import { DEMO_WALLETS } from "@/lib/wallet/demo-wallets";
import { MarketCard } from "@/components/MarketCard";
import { TraderCard } from "@/components/TraderCard";
import { FeedList } from "@/components/FeedList";
import { MarketTicker } from "@/components/MarketTicker";
import { FollowBand } from "@/components/FollowBand";
import { FOLLOW_CTA } from "@/lib/follow/cta";
import { EmptyState } from "@/components/EmptyState";
import { formatHumanUsdc, shortAddress } from "@/lib/utils/format";

/**
 * Landing page — hero with the "Follow top traders" CTA, the FollowBand,
 * featured traders (above Trending markets), trending markets, live
 * activity, and the prominent Try Demo button.
 */
export default function Home() {
  const { markets, loading, error, updatedAt, refresh } = useMarkets();
  const { items: feedItems, loading: feedLoading } = useFeed(null);
  const { identity, publicKey, balances, status, switchWallet, isExternal } = useWallet();
  const [demoStarted, setDemoStarted] = useState(false);

  const active = markets.filter((m) => m.status === "active");
  const trending = [...active].sort((a, b) => b.liquidityMicro - a.liquidityMicro).slice(0, 6);

  function tryDemo() {
    switchWallet("burner");
    setDemoStarted(true);
  }

  return (
    <div className="space-y-12">
      {/* Hero */}
      <section className="px-1 pb-2 pt-6 text-center sm:pt-10">
        <p className="inline-flex items-center rounded-full border border-green-400/30 bg-green-400/10 px-3 py-1 text-xs font-semibold text-green-300">
          Social prediction trading · Solana Devnet · PREDICT pm-AMM
        </p>
        <h1 className="mx-auto mt-5 max-w-3xl text-4xl font-bold leading-[1.05] tracking-tight text-slate-50 sm:text-5xl lg:text-6xl">
          Don&apos;t just predict. Follow the people who get it right.
        </h1>
        <p className="mx-auto mt-4 max-w-xl text-base leading-relaxed text-slate-400 sm:text-lg">
          Discover YES/NO prediction markets, trade them with play-money mUSDC, follow
          forecasters with verified on-chain records, and copy their trades — signed by
          your own wallet, never automatically.
        </p>
        <div className="mx-auto mt-7 flex max-w-md flex-col items-center gap-3 sm:max-w-none sm:flex-row sm:justify-center">
          <button
            type="button"
            onClick={tryDemo}
            disabled={isExternal}
            title={
              isExternal
                ? "Disconnect your connected wallet (top right) to use the demo wallet"
                : undefined
            }
            className="min-h-[48px] w-full rounded-lg bg-green-500 px-7 py-3.5 text-base font-semibold text-white shadow-lg shadow-green-500/25 transition hover:bg-green-600 disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto"
          >
            Try Demo — get a test wallet
          </button>
          <Link
            href={FOLLOW_CTA.primary.href}
            className="flex min-h-[48px] w-full items-center justify-center rounded-lg bg-slate-100 px-7 py-3.5 text-base font-semibold text-slate-900 shadow-lg shadow-black/30 transition hover:bg-white sm:w-auto"
          >
            {FOLLOW_CTA.primary.label} →
          </Link>
          <Link
            href="/discover"
            className="min-h-[48px] w-full rounded-lg border border-slate-500/30 px-7 py-3.5 text-center text-base font-semibold text-slate-100 transition hover:border-green-400/50 hover:text-green-300 sm:w-auto"
          >
            Discover markets
          </Link>
        </div>

        {demoStarted && !isExternal ? (
          <div className="mx-auto mt-7 max-w-md rounded-2xl border border-green-400/30 bg-green-400/5 px-5 py-4 text-left text-sm shadow-lg shadow-black/20">
            <p className="font-semibold text-green-300">
              Demo wallet ready — {identity.label}
            </p>
            <p className="mt-1 font-mono text-slate-200">
              {publicKey ? shortAddress(publicKey.toBase58(), 8) : "Provisioning…"}
            </p>
            <p className="tabular mt-1 text-slate-300">
              Balance:{" "}
              {balances ? formatHumanUsdc(balances.usdc) : "loading…"} · SOL{" "}
              {balances ? balances.sol.toFixed(4) : "…"} · status: {status}
            </p>
            <p className="mt-1 text-xs leading-relaxed text-slate-400">
              Test tokens with no monetary value. The faucet tops this wallet up with
              1,000 mUSDC when it runs low. It does not add SOL — every trade still needs
              a little SOL for the network fee.
            </p>
            <Link href="/discover" className="mt-2 inline-block font-semibold text-green-300 hover:text-green-200">
              Start trading →
            </Link>
          </div>
        ) : (
          <p className="mx-auto mt-5 max-w-md text-xs leading-relaxed text-slate-500">
            Try Demo provisions a Devnet burner wallet in this browser (key stored in
            localStorage — devnet play money only, never use this pattern for real funds).
          </p>
        )}
      </section>

      {/* Live market ticker */}
      <MarketTicker markets={markets} />

      {/* Follow top traders — hero-level band, directly under the hero */}
      <FollowBand />

      {/* Featured traders — above Trending markets: following profitable
          forecasters is the main selling point. Cards link to profiles,
          where Follow lives (SIWS-gated); the footer CTA leads to /traders. */}
      <section id="traders">
        <p className="text-xs font-bold uppercase tracking-[0.18em] text-green-300">
          Follow top traders
        </p>
        <h2 className="mt-2 text-2xl font-bold tracking-tight text-slate-50 sm:text-3xl">
          Traders worth following
        </h2>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-slate-400 sm:text-base">
          Forecasters ranked by verified on-chain results — never self-reported
          claims. Open a trader&apos;s card to follow them and set up copy trading.
          Every copy is signed by your own wallet, never automatic.
        </p>
        <div className="mt-5 grid gap-5 sm:grid-cols-3">
          {DEMO_WALLETS.map((w) => (
            <TraderCard
              key={w.id}
              trader={{
                address: w.address ?? null,
                label: w.label,
                role: w.role,
                illustrative: true,
                href: w.address ? `/trader/${w.address}` : undefined,
              }}
            />
          ))}
        </div>
        <p className="mt-4 text-xs text-slate-500">
          Demo wallets are fixed Devnet addresses. Open a trader&apos;s card to see
          their profile and verified on-chain history.
        </p>
        <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-center">
          <Link
            href={FOLLOW_CTA.primary.href}
            className="flex min-h-[48px] items-center justify-center rounded-lg bg-green-500 px-7 py-3 text-base font-semibold text-white shadow-lg shadow-green-500/25 transition hover:bg-green-600 sm:w-auto"
          >
            {FOLLOW_CTA.primary.label} →
          </Link>
          <Link
            href={FOLLOW_CTA.secondary.href}
            className="flex min-h-[48px] items-center justify-center rounded-lg border border-slate-500/30 px-7 py-3 text-base font-semibold text-slate-100 transition hover:border-green-400/50 hover:text-green-300 sm:w-auto"
          >
            {FOLLOW_CTA.secondary.label} →
          </Link>
        </div>
      </section>

      {/* Trending markets */}
      <section>
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-xl font-bold tracking-tight text-slate-50">Trending markets</h2>
          <Link href="/discover" className="text-sm font-semibold text-green-400 hover:text-green-300">
            View all →
          </Link>
        </div>
        {loading ? (
          // Neutral skeleton cards while the first fetch is in flight —
          // same grid and card shape as the loaded list, no figures.
          <div
            aria-busy="true"
            aria-label="Loading markets"
            className="mt-5 grid gap-5 sm:grid-cols-2 lg:grid-cols-3"
          >
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <div
                key={i}
                className="rounded-2xl border border-slate-500/20 bg-[#0B1220] p-5"
              >
                <div className="h-5 w-3/4 animate-pulse rounded bg-slate-500/30 motion-reduce:animate-none" />
                <div className="mt-4 flex items-end justify-between gap-3">
                  <div className="h-8 w-16 animate-pulse rounded bg-slate-500/30 motion-reduce:animate-none" />
                  <div className="h-8 w-16 animate-pulse rounded bg-slate-500/30 motion-reduce:animate-none" />
                </div>
                <div className="mt-4 h-2 w-full animate-pulse rounded bg-slate-500/20 motion-reduce:animate-none" />
              </div>
            ))}
          </div>
        ) : error ? (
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
            className="mt-4"
          />
        ) : trending.length === 0 ? (
          <EmptyState
            title="No active markets right now"
            body={
              <p>
                {markets.length === 0
                  ? "No markets were returned from Devnet."
                  : "All listed markets are expired or resolved."}{" "}
                New demo markets are created for the judge walkthrough — check back, or refresh.
              </p>
            }
            action={
              <button
                type="button"
                onClick={() => void refresh()}
                className="rounded-lg bg-green-500 px-4 py-2.5 text-sm font-semibold text-white hover:bg-green-600"
              >
                Refresh
              </button>
            }
            className="mt-4"
          />
        ) : (
          <>
            <div className="mt-5 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {trending.map((m) => (
                <MarketCard key={m.pda.toBase58()} market={m} />
              ))}
            </div>
            <p className="mt-4 text-xs text-slate-500">
              {active.length} active market{active.length === 1 ? "" : "s"} ·{" "}
              {markets.length} listed on Devnet · updated{" "}
              {updatedAt ? new Date(updatedAt).toLocaleTimeString() : "—"} · refreshes every 15s
            </p>
          </>
        )}
      </section>

      {/* Live activity — recent verified trades from across MirrorMarkets
          (platform-wide, not just traders you follow). */}
      <section>
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-xl font-bold tracking-tight text-slate-50">Live activity</h2>
          <Link href="/copy" className="text-sm font-semibold text-green-400 hover:text-green-300">
            Copy trading →
          </Link>
        </div>
        <p className="mt-1 text-sm text-slate-400">
          Recent verified trades from across MirrorMarkets.
        </p>
        <div className="mt-5">
          <FeedList items={feedItems} loading={feedLoading} scope="platform" />
        </div>
      </section>
    </div>
  );
}
