"use client";

import { use, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useTraderStats } from "@/hooks/useTraderStats";
import { useAnimatedNumber } from "@/hooks/useAnimatedNumber";
import { useAuth, getSiwsToken } from "@/hooks/useAuth";
import { useFeed } from "@/hooks/useFeed";
import {
  canCopyPosition,
  useLeaderPositions,
  type LeaderPosition,
} from "@/hooks/useLeaderPositions";
import {
  mapApiOpportunity,
  type ApiOpportunity,
  type CopyOpportunity,
} from "@/hooks/useCopyOpportunities";
import { loadLocalCopySettings } from "@/lib/copy/settings-sync";
import type { CopySettings } from "@/lib/copy/engine";
import { useWallet } from "@/components/WalletProvider";
import { StatCard } from "@/components/StatCard";
import { EmptyState } from "@/components/EmptyState";
import { FeedList } from "@/components/FeedList";
import { CopyModal } from "@/components/CopyModal";
import { AccountLink } from "@/components/TxLink";
import { formatMusdc, formatPrice } from "@/lib/utils/format";
import { getSupabase } from "@/lib/supabase/client";
import { supabaseConfigured } from "@/lib/config";

/**
 * Public trader profile — wallet, username, bio, follower/following counts,
 * accuracy, realized P&L, ROI, resolved count, activity. All stats come from
 * verified trades only; a thin sample shows "insufficient data", never
 * invented numbers.
 */
export default function TraderProfilePage({
  params,
}: {
  params: Promise<{ address: string }>;
}) {
  const { address } = use(params);
  const { stats, loading, error, refresh } = useTraderStats(address);
  const { configured, authenticated, signingIn, error: authError, signIn, signOut } = useAuth();
  const { items: activity, loading: feedLoading } = useFeed(null, 20);
  const { publicKey } = useWallet();
  const [following, setFollowing] = useState(false);
  const [followBusy, setFollowBusy] = useState(false);
  const [followNote, setFollowNote] = useState<string | null>(null);

  const ownProfile = publicKey?.toBase58() === address;
  const traderActivity = activity.filter((i) => i.walletAddress === address);

  // Open positions for this leader, each with the market's open/closed
  // state and the leader's original buy trade (the leaderTradeId a copy
  // posts). Read from the same Supabase index as the Portfolio page.
  const {
    positions,
    loading: positionsLoading,
    error: positionsError,
    markets,
    refresh: refreshPositions,
  } = useLeaderPositions(address);
  // Copy settings for the CopyModal: this browser's saved settings, or the
  // demo preset when nothing is saved — same source as the /copy page.
  const [settings] = useState<CopySettings>(() => loadLocalCopySettings());
  const [selected, setSelected] = useState<CopyOpportunity | null>(null);
  // "marketId:side" of the row whose POST is in flight, else null.
  const [creatingKey, setCreatingKey] = useState<string | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);

  const selectedMarket = useMemo(
    () =>
      selected
        ? (markets.find((m) => m.marketId === selected.marketId) ?? null)
        : null,
    [selected, markets],
  );

  /**
   * "Copy this position": create a copy opportunity for the leader's
   * original buy behind this position, then open the same review-and-sign
   * CopyModal the /copy page uses — the follower reviews a FRESH quote and
   * signs manually, exactly like a normal copy opportunity. The POST is
   * SIWS-gated: 201 with a fresh opportunity, or 200 with the existing
   * pending/approved one (the record route auto-creates one for every
   * follower with enabled settings, so the existing one is the common
   * case) — both shaped like a GET entry; a 4xx carries a clear error
   * message, shown inline.
   */
  async function copyPosition(position: LeaderPosition) {
    setCopyError(null);
    if (!publicKey || !position.leaderTradeId) return;
    const token = getSiwsToken(publicKey.toBase58());
    if (!token) {
      setCopyError("Your sign-in expired — sign in with your wallet again, then copy.");
      return;
    }
    const key = `${position.marketId}:${position.side}`;
    setCreatingKey(key);
    try {
      const res = await fetch("/api/copy/opportunities", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ leaderTradeId: position.leaderTradeId }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        opportunity?: ApiOpportunity;
      };
      if (!res.ok) throw new Error(body.error ?? res.statusText);
      // The 201 body carries the opportunity shaped like a GET entry —
      // either wrapped ({ opportunity }) or bare. Anything else is a
      // server bug, surfaced instead of opening a modal on garbage.
      const raw = (body.opportunity ?? body) as ApiOpportunity;
      if (!raw?.event?.id) {
        throw new Error("The server returned an unexpected response.");
      }
      setSelected(mapApiOpportunity(raw));
    } catch (e) {
      setCopyError(`Could not create the copy opportunity: ${(e as Error).message}`);
    } finally {
      setCreatingKey(null);
    }
  }

  // The feed starts as [] with loading=false, so "settled" is tracked
  // separately: only after a fetch has run may the empty state show.
  // (When Supabase is unconfigured the feed never fetches — it is empty
  // by definition, so the empty state shows at once there.)
  const feedStartedRef = useRef(false);
  const [feedSettled, setFeedSettled] = useState(false);
  useEffect(() => {
    if (feedLoading) {
      feedStartedRef.current = true;
      return;
    }
    if (feedStartedRef.current) setFeedSettled(true);
  }, [feedLoading]);

  useEffect(() => {
    // Follow state is read from Supabase when configured and signed in.
    if (!supabaseConfigured() || !authenticated || !publicKey) return;
    const sb = getSupabase();
    if (!sb) return;
    void sb
      .from("follows")
      .select("id")
      .eq("follower_wallet", publicKey.toBase58())
      .eq("following_wallet", address)
      .maybeSingle()
      .then(({ data }) => setFollowing(Boolean(data)));
  }, [authenticated, publicKey, address]);

  async function toggleFollow() {
    setFollowNote(null);
    if (!configured) {
      setFollowNote("Following needs Supabase configured (see .env.example).");
      return;
    }
    if (!authenticated) {
      setFollowNote("Sign in with your wallet first (SIWS), then follow.");
      return;
    }
    if (ownProfile) {
      setFollowNote("You cannot follow yourself.");
      return;
    }
    // Follow/unfollow go through /api/follows with the SIWS JWT: the route
    // verifies the session itself and writes with the service-role client.
    // The browser client cannot write here — its RLS policies need a
    // Supabase Auth session, and wallet UUIDs have no auth.users row.
    if (!publicKey) return;
    const token = getSiwsToken(publicKey.toBase58());
    if (!token) {
      setFollowNote("Your sign-in expired — sign in with your wallet again, then follow.");
      return;
    }
    setFollowBusy(true);
    try {
      const res = await fetch("/api/follows", {
        method: following ? "DELETE" : "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          followerWallet: publicKey.toBase58(),
          followingWallet: address,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(body.error ?? res.statusText);
      setFollowing(!following);
      // Re-read follow state (follower count) so it updates at once instead
      // of staying stale until the next reload.
      void refresh();
    } catch (e) {
      setFollowNote(`Follow failed: ${(e as Error).message}`);
    } finally {
      setFollowBusy(false);
    }
  }

  const accuracy =
    stats?.accuracyBps !== null && stats?.accuracyBps !== undefined
      ? `${(stats.accuracyBps / 100).toFixed(1)}%`
      : "—";
  // PnL/ROI ease to the new verified value on refresh; reduced motion jumps.
  const animatedPnl = useAnimatedNumber(stats?.realizedPnlMicro ?? 0);
  const animatedRoiBps = useAnimatedNumber(stats?.roiBps ?? 0);
  const roi =
    stats?.roiBps !== null && stats?.roiBps !== undefined
      ? `${(animatedRoiBps / 100).toFixed(1)}%`
      : "—";

  return (
    <div className="space-y-8">
      <Link href="/traders" className="text-sm font-semibold text-green-400 hover:text-green-300">
        ← All traders
      </Link>

      <div className="rounded-2xl border border-slate-500/20 bg-[#0B1220] p-5 sm:p-6">
        {loading ? (
          <p className="text-sm text-slate-400">Loading profile…</p>
        ) : error ? (
          <p className="text-sm text-red-300">{error}</p>
        ) : (
          <>
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="flex min-w-0 items-start gap-4">
                <span
                  aria-hidden
                  className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full border border-green-400/30 bg-green-400/10 text-2xl font-bold text-green-300"
                >
                  {((stats?.username ?? stats?.displayName ?? "T").trim().charAt(0) || "T").toUpperCase()}
                </span>
                <div className="min-w-0">
                  <h1 className="text-3xl font-bold tracking-tight text-slate-50">
                    {stats?.username ?? stats?.displayName ?? "Trader"}
                  </h1>
                  <p className="mt-1 text-sm text-slate-400">
                    <AccountLink address={address} />
                  </p>
                  {stats?.bio ? (
                    <p className="mt-2 max-w-xl text-sm leading-relaxed text-slate-300">{stats.bio}</p>
                  ) : (
                    <p className="mt-2 text-sm text-slate-500">No bio yet.</p>
                  )}
                  <p className="mt-2 text-sm text-slate-400">
                    <span className="tabular font-semibold text-slate-100">{stats?.followers ?? 0}</span>{" "}
                    followers ·{" "}
                    <span className="tabular font-semibold text-slate-100">{stats?.following ?? 0}</span>{" "}
                    following
                  </p>
                </div>
              </div>
              <div className="flex w-full flex-col gap-2 sm:w-auto">
                <button
                  type="button"
                  onClick={() => void toggleFollow()}
                  disabled={followBusy || ownProfile}
                  className="min-h-[44px] rounded-lg bg-green-500 px-5 py-2.5 font-semibold text-white transition-all duration-150 disabled:opacity-50 hover:bg-green-600 active:scale-[0.98]"
                >
                  {ownProfile ? "This is you" : following ? "Unfollow" : "Follow"}
                </button>
                <Link
                  href={`/copy?leader=${address}`}
                  className="min-h-[44px] rounded-lg border border-green-400/40 px-5 py-2.5 text-center font-semibold text-green-300 transition-all duration-150 hover:bg-green-400/10 active:scale-[0.98]"
                >
                  Copy Trader
                </Link>
              </div>
            </div>
            {followNote ? (
              <p className="mt-3 text-sm leading-relaxed text-amber-300">{followNote}</p>
            ) : null}
            {!configured ? (
              <p className="mt-3 text-sm leading-relaxed text-slate-400">
                Following and copy settings need Supabase configured — social features are
                unavailable until then. On-chain stats below still work from verified trades.
              </p>
            ) : !authenticated ? (
              <div className="mt-4 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => void signIn()}
                  disabled={signingIn}
                  className="rounded-lg border border-slate-500/30 px-3 py-2 text-sm text-slate-200 transition-all duration-150 disabled:opacity-50 hover:border-green-400/50 active:scale-95"
                >
                  {signingIn ? "Signing in…" : "Sign in with wallet (SIWS)"}
                </button>
                {authError ? <span className="text-sm text-red-300">{authError}</span> : null}
              </div>
            ) : (
              <button
                type="button"
                onClick={signOut}
                className="mt-4 rounded-lg border border-slate-500/30 px-3 py-2 text-sm text-slate-200 transition-all duration-150 hover:border-red-400/50 active:scale-95"
              >
                Sign out
              </button>
            )}
          </>
        )}
      </div>

      <div>
        <h2 className="text-lg font-bold tracking-tight text-slate-50">Verified performance</h2>
        <p className="mt-1 text-sm text-slate-400">
          From verified on-chain trades only. Accuracy counts resolved markets; ROI is
          realized P&amp;L ÷ total staked.
        </p>
        {!stats ? (
          <p className="mt-4 text-sm text-slate-400">Loading verified performance…</p>
        ) : !stats.hasHistory ? (
          <EmptyState
            title="Insufficient data"
            body={
              <p>
                This wallet has no verified trade history yet, so there is nothing to rank it
                on. Any performance shown for it elsewhere would be invented — we don&apos;t do
                that.
              </p>
            }
            className="mt-4 py-6"
          />
        ) : (
          <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard
              label="Accuracy (resolved only)"
              value={accuracy}
              sub={
                stats.resolvedCount < 5
                  ? `${stats.correctCount}/${stats.resolvedCount} resolved — needs ≥5 for a meaningful rate`
                  : `${stats.correctCount}/${stats.resolvedCount} resolved`
              }
            />
            <StatCard
              label="Realized P&L"
              value={formatMusdc(animatedPnl)}
              tone={stats.realizedPnlMicro > 0 ? "good" : stats.realizedPnlMicro < 0 ? "bad" : "default"}
            />
            <StatCard label="ROI" value={roi} sub="Realized P&L ÷ total staked" />
            <StatCard
              label="Trades"
              value={String(stats.tradesCount)}
              sub={`${stats.resolvedCount} resolved predictions`}
            />
          </div>
        )}
      </div>

      <div>
        <h2 className="text-lg font-bold tracking-tight text-slate-50">Open positions</h2>
        <p className="mt-1 text-sm text-slate-400">
          Positions this trader currently holds. Copying one opens the same
          review-and-sign flow as a normal copy opportunity — you review a
          fresh quote and sign it yourself, nothing is copied automatically.
        </p>
        <div className="mt-4">
          {positionsLoading ? (
            <p className="text-sm text-slate-400">Loading positions…</p>
          ) : positionsError ? (
            <p className="text-sm text-red-300">{positionsError}</p>
          ) : !supabaseConfigured() ? (
            <EmptyState
              title="Positions unavailable"
              body={
                <p>
                  Positions need Supabase configured — on-chain stats above still work
                  from verified trades.
                </p>
              }
              className="py-6"
            />
          ) : positions.length === 0 ? (
            <EmptyState
              title="No open positions"
              body={
                <p>
                  This trader holds no positions in the index right now. Positions
                  appear here once their trades are recorded.
                </p>
              }
              className="py-6"
            />
          ) : (
            <ul className="space-y-3">
              {positions.map((p) => {
                const key = `${p.marketId}:${p.side}`;
                const showCopy = canCopyPosition({
                  authenticated,
                  following,
                  ownProfile,
                  isOpen: p.isOpen,
                  leaderTradeId: p.leaderTradeId,
                });
                return (
                  <li
                    key={key}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-500/20 bg-[#0B1220] px-4 py-3.5"
                  >
                    <div className="min-w-0 text-sm">
                      <p className="font-semibold text-slate-100">
                        <Link
                          href={`/market/${p.marketId}`}
                          className="hover:text-green-300"
                        >
                          {p.marketName}
                        </Link>{" "}
                        <span
                          className={p.side === "yes" ? "text-green-400" : "text-red-400"}
                        >
                          {p.side.toUpperCase()}
                        </span>
                      </p>
                      <p className="mt-1 text-slate-400">
                        <span className="tabular font-semibold text-slate-100">
                          {formatMusdc(p.sizeMicro)} {p.side.toUpperCase()} tokens
                        </span>{" "}
                        · cost {formatMusdc(p.costBasisMicro)} · avg price{" "}
                        {p.avgEntryPriceBps === null
                          ? "—"
                          : formatPrice(p.avgEntryPriceBps / 10000)}
                      </p>
                      <p className="mt-1 text-slate-500">
                        {p.statusLabel}
                        {!p.isOpen ? " — copying is unavailable for closed markets." : ""}
                      </p>
                    </div>
                    {showCopy ? (
                      <button
                        type="button"
                        onClick={() => void copyPosition(p)}
                        disabled={creatingKey === key}
                        className="rounded-lg bg-green-500 px-4 py-2.5 font-semibold text-white transition-all duration-150 disabled:opacity-50 hover:bg-green-600 active:scale-[0.98]"
                      >
                        {creatingKey === key ? "Creating…" : "Copy this position"}
                      </button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        {copyError ? (
          <p className="mt-3 rounded-lg border border-red-400/30 bg-red-400/5 px-3 py-2.5 text-sm leading-relaxed text-red-200">
            {copyError}
          </p>
        ) : null}
      </div>

      <div>
        <h2 className="text-lg font-bold tracking-tight text-slate-50">Recent activity</h2>
        <div className="mt-4">
          {!supabaseConfigured() || feedSettled ? (
            traderActivity.length === 0 ? (
              <EmptyState
                title="No recorded activity"
                body={
                  <p>
                    No verified trades from this wallet are indexed yet. Trades made through
                    MirrorMarkets appear here once the server records them (Supabase required).
                  </p>
                }
                className="py-6"
              />
            ) : (
              <FeedList items={traderActivity} />
            )
          ) : (
            <p className="text-sm text-slate-400">Loading activity…</p>
          )}
        </div>
      </div>

      {selected ? (
        <CopyModal
          open
          onClose={() => setSelected(null)}
          opportunity={selected}
          market={selectedMarket}
          settings={settings}
          // Current copy exposure is unknown without the follower's own
          // index (same as the /copy page, which also passes 0); the
          // modal's own validation still enforces balance and caps.
          currentExposureMicro={0}
          onExecuted={() => void refreshPositions()}
        />
      ) : null}
    </div>
  );
}
