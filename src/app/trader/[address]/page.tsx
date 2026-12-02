"use client";

import { use, useEffect, useState } from "react";
import Link from "next/link";
import { useTraderStats } from "@/hooks/useTraderStats";
import { useAuth } from "@/hooks/useAuth";
import { useFeed } from "@/hooks/useFeed";
import { useWallet } from "@/components/WalletProvider";
import { StatCard } from "@/components/StatCard";
import { EmptyState } from "@/components/EmptyState";
import { FeedList } from "@/components/FeedList";
import { AccountLink } from "@/components/TxLink";
import { formatMusdc } from "@/lib/utils/format";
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
  const { stats, loading, error } = useTraderStats(address);
  const { configured, authenticated, signingIn, error: authError, signIn, signOut } = useAuth();
  const { items: activity } = useFeed(null, 20);
  const { publicKey } = useWallet();
  const [following, setFollowing] = useState(false);
  const [followBusy, setFollowBusy] = useState(false);
  const [followNote, setFollowNote] = useState<string | null>(null);

  const ownProfile = publicKey?.toBase58() === address;
  const traderActivity = activity.filter((i) => i.walletAddress === address);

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
    const sb = getSupabase();
    if (!sb || !publicKey) return;
    setFollowBusy(true);
    try {
      if (following) {
        const { error: e } = await sb
          .from("follows")
          .delete()
          .eq("follower_wallet", publicKey.toBase58())
          .eq("following_wallet", address);
        if (e) throw new Error(e.message);
        setFollowing(false);
      } else {
        // follows requires the profile UUIDs as well as the wallet addresses.
        const [{ data: followerProfile }, { data: followingProfile }] = await Promise.all([
          sb.from("profiles").select("id").eq("wallet_address", publicKey.toBase58()).maybeSingle(),
          sb.from("profiles").select("id").eq("wallet_address", address).maybeSingle(),
        ]);
        if (!followerProfile || !followingProfile) {
          setFollowNote(
            "Both wallets need a profile before following works — sign in to create yours, and the trader needs one too.",
          );
          return;
        }
        const { error: e } = await sb.from("follows").insert({
          follower_id: followerProfile.id,
          following_id: followingProfile.id,
          follower_wallet: publicKey.toBase58(),
          following_wallet: address,
        });
        if (e) throw new Error(e.message);
        setFollowing(true);
      }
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
  const roi =
    stats?.roiBps !== null && stats?.roiBps !== undefined
      ? `${(stats.roiBps / 100).toFixed(1)}%`
      : "—";

  return (
    <div className="space-y-6">
      <Link href="/traders" className="text-sm font-semibold text-green-400 hover:text-green-300">
        ← All traders
      </Link>

      <div className="rounded-xl border border-slate-500/20 bg-[#0B1220] p-5">
        {loading ? (
          <p className="text-sm text-slate-400">Loading profile…</p>
        ) : error ? (
          <p className="text-sm text-red-300">{error}</p>
        ) : (
          <>
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <h1 className="text-2xl font-bold text-slate-50">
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
              <div className="flex flex-col gap-2">
                <button
                  type="button"
                  onClick={() => void toggleFollow()}
                  disabled={followBusy || ownProfile}
                  className="rounded-md bg-green-500 px-4 py-2 font-semibold text-white disabled:opacity-50 hover:bg-green-600"
                >
                  {ownProfile ? "This is you" : following ? "Unfollow" : "Follow"}
                </button>
                <Link
                  href={`/copy?leader=${address}`}
                  className="rounded-md border border-green-400/40 px-4 py-2 text-center font-semibold text-green-300 hover:bg-green-400/10"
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
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => void signIn()}
                  disabled={signingIn}
                  className="rounded-md border border-slate-500/30 px-3 py-1.5 text-sm text-slate-200 disabled:opacity-50 hover:border-green-400/50"
                >
                  {signingIn ? "Signing in…" : "Sign in with wallet (SIWS)"}
                </button>
                {authError ? <span className="text-sm text-red-300">{authError}</span> : null}
              </div>
            ) : (
              <button
                type="button"
                onClick={signOut}
                className="mt-3 rounded-md border border-slate-500/30 px-3 py-1.5 text-sm text-slate-200 hover:border-red-400/50"
              >
                Sign out
              </button>
            )}
          </>
        )}
      </div>

      <div>
        <h2 className="text-lg font-bold text-slate-50">Verified performance</h2>
        <p className="mt-1 text-sm text-slate-400">
          From verified on-chain trades only. Accuracy counts resolved markets; ROI is
          realized P&amp;L ÷ total staked.
        </p>
        {!stats?.hasHistory ? (
          <EmptyState
            title="Insufficient data"
            body={
              <p>
                This wallet has no verified trade history yet, so there is nothing to rank it
                on. Any performance shown for it elsewhere would be invented — we don&apos;t do
                that.
              </p>
            }
            className="mt-4"
          />
        ) : (
          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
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
              value={formatMusdc(stats.realizedPnlMicro)}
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
        <h2 className="text-lg font-bold text-slate-50">Recent activity</h2>
        <div className="mt-4">
          {traderActivity.length === 0 ? (
            <EmptyState
              title="No recorded activity"
              body={
                <p>
                  No verified trades from this wallet are indexed yet. Trades made through
                  MirrorMarkets appear here once the server records them (Supabase required).
                </p>
              }
            />
          ) : (
            <FeedList items={traderActivity} />
          )}
        </div>
      </div>
    </div>
  );
}
