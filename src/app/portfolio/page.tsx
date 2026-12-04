"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useWallet } from "@/components/WalletProvider";
import { useMarkets } from "@/hooks/useMarkets";
import { useAnimatedNumber } from "@/hooks/useAnimatedNumber";
import { getSiwsToken } from "@/hooks/useAuth";
import { StatCard } from "@/components/StatCard";
import { EmptyState } from "@/components/EmptyState";
import { TxLink } from "@/components/TxLink";
import { formatHumanUsdc, formatMusdc } from "@/lib/utils/format";
import {
  positionCurrentValueMicro,
  totalUnrealizedPnlMicro,
  unrealizedPnlMicro,
} from "@/lib/portfolio/pnl";
import { getConnection } from "@/lib/solana/connection";
import { verifyTransaction } from "@/lib/predict/verify";
import { getSupabase } from "@/lib/supabase/client";
import { supabaseConfigured } from "@/lib/config";

interface PositionRow {
  marketId: number;
  side: "yes" | "no";
  yesBalance: number;
  noBalance: number;
  costBasis: number;
  realizedPnl: number;
  claimed: boolean;
}

interface TradeRow {
  id: string;
  signature: string;
  marketId: number;
  side: string;
  amountMicro: number;
  isCopy: boolean;
  createdAt: string;
}

/**
 * Portfolio — available mUSDC, open positions, total exposure, realized /
 * unrealized P&L, copied vs original trades, claimable winnings, tx history.
 *
 * Money comes from the chain (wallet balances) and, when configured, from the
 * Supabase index of verified trades/positions. Without Supabase, positions and
 * history are honestly empty — never derived from invented data.
 */
interface ClaimState {
  phase: "signing" | "verifying" | "error";
  error?: string;
}

interface ClaimedNow {
  marketId: number;
  side: string;
  amountMicro: number;
  signature: string;
  recordNote?: string;
}

export default function PortfolioPage() {
  const { publicKey, balances, status, refresh, client } = useWallet();
  const { markets } = useMarkets();
  const [positions, setPositions] = useState<PositionRow[]>([]);
  const [trades, setTrades] = useState<TradeRow[]>([]);
  const [loadingIndex, setLoadingIndex] = useState(false);
  const [claims, setClaims] = useState<Record<string, ClaimState>>({});
  const [claimedNow, setClaimedNow] = useState<ClaimedNow[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);

  // Reload positions + trade history from the Supabase index. Shared by
  // the mount effect and the chain-sync below so both see the same rows.
  const loadIndex = useCallback(async () => {
    if (!supabaseConfigured() || !publicKey) {
      setPositions([]);
      setTrades([]);
      return;
    }
    const sb = getSupabase();
    if (!sb) return;
    setLoadingIndex(true);
    const addr = publicKey.toBase58();
    const [{ data: pos }, { data: tr }] = await Promise.all([
      sb.from("positions").select("*").eq("wallet_address", addr).order("updated_at", { ascending: false }),
      sb.from("trades").select("*").eq("wallet_address", addr).order("created_at", { ascending: false }).limit(50),
    ]);
    setPositions(
      (pos ?? []).map((p) => ({
        marketId: p.market_id,
        // The ledger (record_trade, migration 0007) only ever writes
        // "yes" / "no" to positions.side.
        side: p.side as "yes" | "no",
        yesBalance: Number(p.yes_balance_micro ?? 0),
        noBalance: Number(p.no_balance_micro ?? 0),
        costBasis: Number(p.cost_basis_micro ?? 0),
        realizedPnl: Number(p.realized_pnl_micro ?? 0),
        claimed: Boolean(p.claimed),
      })),
    );
    setTrades(
      (tr ?? []).map((t) => ({
        id: t.id,
        signature: t.signature,
        marketId: t.market_id,
        side: t.side,
        amountMicro: Number(t.amount_micro),
        isCopy: Boolean(t.is_copy),
        createdAt: t.created_at,
      })),
    );
    setLoadingIndex(false);
  }, [publicKey]);

  useEffect(() => {
    void loadIndex();
  }, [loadIndex]);

  /**
   * Recover trades whose client-side recording was lost: POST
   * /api/trades/backfill scans this wallet's recent on-chain swaps,
   * verifies each with the Phase 1 verifier, and records the missing ones
   * through the atomic record_trade RPC. Requires a SIWS session (the
   * endpoint only ever touches the session wallet's own trades).
   */
  async function syncFromChain() {
    if (!publicKey) return;
    setSyncing(true);
    setSyncMessage(null);
    try {
      const token = getSiwsToken(publicKey.toBase58());
      const res = await fetch("/api/trades/backfill", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ walletAddress: publicKey.toBase58() }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        recorded?: unknown[];
        alreadyRecorded?: unknown[];
        failed?: { signature: string; reason: string }[];
        capped?: boolean;
      };
      if (!res.ok) {
        setSyncMessage(
          `Sync failed: ${body.error ?? res.statusText}${res.status === 401 ? " — sign in with your wallet first." : ""}`,
        );
        return;
      }
      const n = (body.recorded ?? []).length;
      const already = (body.alreadyRecorded ?? []).length;
      const failedCount = (body.failed ?? []).length;
      const failedNote =
        failedCount > 0 ? ` ${failedCount} could not be verified and were skipped.` : "";
      const cappedNote = body.capped ? " (Scan capped at 25 recent signatures.)" : "";
      setSyncMessage(
        n > 0
          ? `Synced ${n} trade${n === 1 ? "" : "s"} from the chain — your positions are updated below.${already > 0 ? ` ${already} were already recorded.` : ""}${failedNote}${cappedNote}`
          : `No missing trades found on-chain (${already} already recorded).${failedNote}${cappedNote}`,
      );
      await loadIndex();
      await refresh();
    } catch (e) {
      setSyncMessage(`Sync failed: ${(e as Error).message}`);
    } finally {
      setSyncing(false);
    }
  }

  const marketName = (id: number) =>
    markets.find((m) => m.marketId === id)?.name ?? `Market #${id}`;

  const totalExposureMicro = positions.reduce((sum, p) => sum + p.costBasis, 0);
  const realizedPnlMicro = positions.reduce((sum, p) => sum + p.realizedPnl, 0);
  // Eases to the new value when the index refreshes; reduced motion jumps.
  const animatedRealizedPnl = useAnimatedNumber(realizedPnlMicro);
  // Unrealized P&L is mark-to-market at the current YES/NO price (a YES
  // token is worth yesPrice, a NO token 1 - yesPrice; 1/0 once resolved,
  // so a resolved position values at its claimable payout). A position
  // whose market is not in the live list has no current price and is
  // excluded from the total, never guessed.
  const yesPriceFor = (p: PositionRow): number | null =>
    markets.find((m) => m.marketId === p.marketId)?.yesPrice ?? null;
  const unrealized = totalUnrealizedPnlMicro(positions, yesPriceFor);
  const animatedUnrealizedPnl = useAnimatedNumber(unrealized.totalMicro);
  const copiedTrades = trades.filter((t) => t.isCopy);
  const originalTrades = trades.filter((t) => !t.isCopy);

  // Claimable winnings: resolved markets where this wallet holds winning tokens.
  // Computable only from the indexed positions + resolution state.
  const claimable = positions.filter((p) => {
    if (p.claimed) return false;
    const m = markets.find((mk) => mk.marketId === p.marketId);
    if (!m || m.status !== "resolved") return false;
    const winning = m.account.winningSide;
    if (winning === 1) return p.side === "yes" && p.yesBalance > 0;
    if (winning === 2) return p.side === "no" && p.noBalance > 0;
    return false;
  });

  /**
   * Claim winnings for one resolved position via the pm-AMM SDK.
   * `send.claimWinnings` takes no amount: it burns ALL of this wallet's YES
   * and NO tokens in the market (both sides, atomically) and pays 1 mUSDC per
   * winning token. The transaction is verified on-chain before the server
   * index is updated (POST /api/claims/record, best-effort — the verified
   * signature is the proof even if the record fails).
   */
  async function claim(p: PositionRow) {
    const key = `${p.marketId}-${p.side}`;
    const amountMicro = p.side === "yes" ? p.yesBalance : p.noBalance;
    if (!client || !publicKey) {
      setClaims((c) => ({ ...c, [key]: { phase: "error", error: "No wallet connected." } }));
      return;
    }
    const market = markets.find((mk) => mk.marketId === p.marketId);
    if (!market || market.status !== "resolved") {
      setClaims((c) => ({
        ...c,
        [key]: { phase: "error", error: "This market is not resolved — nothing can be claimed yet." },
      }));
      return;
    }
    if (amountMicro <= 0) {
      setClaims((c) => ({
        ...c,
        [key]: { phase: "error", error: "No winning tokens held in this market." },
      }));
      return;
    }
    setClaims((c) => ({ ...c, [key]: { phase: "signing" } }));
    try {
      const sig = await client.send.claimWinnings(market.pda);
      setClaims((c) => ({ ...c, [key]: { phase: "verifying" } }));
      const verification = await verifyTransaction(getConnection(), sig, {
        expectedSigner: publicKey.toBase58(),
      });
      if (!verification.ok) {
        setClaims((c) => ({
          ...c,
          [key]: {
            phase: "error",
            error: `Claim sent but verification failed: ${verification.error} (signature ${sig} — check it on Solscan before retrying).`,
          },
        }));
        return;
      }
      let recordNote: string | undefined;
      try {
        // The endpoint requires a SIWS session (Finding 3): send the
        // stored session token for this wallet when one exists.
        const token = getSiwsToken(publicKey.toBase58());
        const res = await fetch("/api/claims/record", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(token ? { authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify({
            signature: sig,
            walletAddress: publicKey.toBase58(),
            marketId: p.marketId,
            side: p.side,
          }),
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          recordNote = `Claim confirmed on-chain, but the server index did not record it (${body.error ?? res.statusText}) — this row may reappear until the index refreshes.`;
        }
      } catch (e) {
        recordNote = `Claim confirmed on-chain, but the server index did not record it (${(e as Error).message}) — this row may reappear until the index refreshes.`;
      }
      setClaims((c) => {
        const next = { ...c };
        delete next[key];
        return next;
      });
      setClaimedNow((list) => [
        ...list,
        { marketId: p.marketId, side: p.side, amountMicro, signature: sig, recordNote },
      ]);
      setPositions((list) =>
        list.filter((row) => !(row.marketId === p.marketId && row.side === p.side)),
      );
      await refresh();
    } catch (e) {
      setClaims((c) => ({
        ...c,
        [key]: { phase: "error", error: `Claim failed: ${(e as Error).message}` },
      }));
    }
  }

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-bold text-slate-50">Portfolio</h1>
        <p className="mt-1 text-sm leading-relaxed text-slate-400">
          Your Devnet wallet — balances live from the chain; positions and history from
          the verified-trade index when Supabase is configured.
        </p>
      </div>

      {!supabaseConfigured() ? (
        <div className="rounded-lg border border-amber-400/30 bg-amber-400/5 px-4 py-3 text-sm leading-relaxed text-amber-100/90">
          Supabase is not configured, so positions, P&amp;L history and claimable winnings
          are not indexed yet. Your balances below are live from Devnet; per-market YES/NO
          holdings are shown on each market page.
        </div>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <StatCard
          label="Available mUSDC"
          value={balances ? formatHumanUsdc(balances.usdc) : "—"}
          sub={`Wallet status: ${status}`}
        />
        <StatCard
          label="SOL (for fees)"
          value={balances ? `${balances.sol.toFixed(4)} SOL` : "—"}
          sub="Devnet SOL — no monetary value"
        />
        <StatCard
          label="Total exposure (cost basis)"
          value={positions.length > 0 ? formatMusdc(totalExposureMicro) : "—"}
          sub={
            positions.length > 0
              ? `${positions.length} open position${positions.length === 1 ? "" : "s"}`
              : "No indexed positions yet"
          }
        />
        <StatCard
          label="Realized P&L"
          value={positions.length > 0 ? formatMusdc(animatedRealizedPnl) : "—"}
          tone={realizedPnlMicro > 0 ? "good" : realizedPnlMicro < 0 ? "bad" : "default"}
          sub={
            positions.length > 0
              ? "From indexed positions"
              : "No indexed positions yet"
          }
        />
        <StatCard
          label="Unrealized P&L"
          value={positions.length > 0 ? formatMusdc(animatedUnrealizedPnl) : "—"}
          tone={unrealized.totalMicro > 0 ? "good" : unrealized.totalMicro < 0 ? "bad" : "default"}
          sub={
            positions.length > 0
              ? unrealized.unpricedCount > 0
                ? `${unrealized.unpricedCount} position${unrealized.unpricedCount === 1 ? "" : "s"} without a live price — excluded`
                : "Mark-to-market at the current price"
              : "No indexed positions yet"
          }
        />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void refresh()}
          className="rounded-md border border-slate-500/30 px-3 py-1.5 text-sm text-slate-200 transition-all duration-150 hover:border-green-400/50 hover:text-green-300 active:scale-95"
        >
          Refresh balances
        </button>
        <button
          type="button"
          disabled={!publicKey || syncing}
          onClick={() => void syncFromChain()}
          title="Scan this wallet's recent on-chain swaps and record any trade the live recorder missed"
          className="rounded-md border border-slate-500/30 px-3 py-1.5 text-sm text-slate-200 transition-all duration-150 disabled:opacity-50 hover:border-green-400/50 hover:text-green-300 active:scale-95"
        >
          {syncing ? "Syncing from chain…" : "Sync missing trades from chain"}
        </button>
      </div>
      {syncMessage ? (
        <p className="rounded-lg border border-slate-500/20 bg-[#0B1220] px-4 py-3 text-sm leading-relaxed text-slate-200">
          {syncMessage}
        </p>
      ) : null}

      {/* Open positions */}
      <section>
        <h2 className="text-lg font-bold text-slate-50">Open positions</h2>
        <div className="mt-4">
          {loadingIndex ? (
            <p className="text-sm text-slate-400">Loading positions…</p>
          ) : positions.length === 0 ? (
            <EmptyState
              title="No open positions indexed"
              body={
                <p>
                  Positions are derived from verified trades in Supabase. Trade on a market
                  first — your YES/NO holdings for that market are shown on its detail page
                  right after the trade confirms.
                </p>
              }
              action={
                <Link
                  href="/discover"
                  className="rounded-md bg-green-500 px-4 py-2 text-sm font-semibold text-white hover:bg-green-600"
                >
                  Discover markets
                </Link>
              }
            />
          ) : (
            <div className="overflow-x-auto rounded-xl border border-slate-500/20">
              <table className="w-full min-w-xl text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-500/20 bg-[#0B1220] text-slate-400">
                    <th className="px-4 py-2 font-medium">Market</th>
                    <th className="px-4 py-2 font-medium">Side</th>
                    <th className="px-4 py-2 font-medium">YES held</th>
                    <th className="px-4 py-2 font-medium">NO held</th>
                    <th className="px-4 py-2 font-medium">Cost basis</th>
                    <th className="px-4 py-2 font-medium">Value now</th>
                    <th className="px-4 py-2 font-medium">Unrealized P&amp;L</th>
                    <th className="px-4 py-2 font-medium">Realized P&amp;L</th>
                  </tr>
                </thead>
                <tbody>
                  {positions.map((p) => {
                    const valueNow = positionCurrentValueMicro(p, yesPriceFor(p));
                    const unrealizedRow = unrealizedPnlMicro(p, yesPriceFor(p));
                    return (
                      <tr key={`${p.marketId}-${p.side}`} className="border-b border-slate-500/10 bg-[#0B1220]">
                        <td className="px-4 py-2">
                          <Link href={`/market/${p.marketId}`} className="font-semibold text-slate-100 hover:text-green-300">
                            {marketName(p.marketId)}
                          </Link>
                        </td>
                        <td className="px-4 py-2 uppercase">{p.side}</td>
                        <td className="tabular px-4 py-2">{formatMusdc(p.yesBalance)}</td>
                        <td className="tabular px-4 py-2">{formatMusdc(p.noBalance)}</td>
                        <td className="tabular px-4 py-2">{formatMusdc(p.costBasis)}</td>
                        <td className="tabular px-4 py-2">{valueNow === null ? "—" : formatMusdc(valueNow)}</td>
                        <td
                          className={
                            unrealizedRow === null
                              ? "tabular px-4 py-2"
                              : unrealizedRow > 0
                                ? "tabular px-4 py-2 text-green-300"
                                : unrealizedRow < 0
                                  ? "tabular px-4 py-2 text-red-300"
                                  : "tabular px-4 py-2"
                          }
                        >
                          {unrealizedRow === null ? "—" : formatMusdc(unrealizedRow)}
                        </td>
                        <td className="tabular px-4 py-2">{formatMusdc(p.realizedPnl)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {positions.length > 0 && unrealized.unpricedCount > 0 ? (
            <p className="mt-2 text-xs text-slate-500">
              {unrealized.unpricedCount} position{unrealized.unpricedCount === 1 ? "" : "s"} without a live
              market price — value and unrealized P&amp;L are shown as “—” rather than guessed.
            </p>
          ) : null}
        </div>
      </section>

      {/* Claimable winnings */}
      <section>
        <h2 className="text-lg font-bold text-slate-50">Claimable winnings</h2>
        <p className="mt-1 text-sm text-slate-400">
          Claiming burns <strong className="text-slate-200">all</strong> YES and NO tokens
          you hold in that market — both sides — and pays 1 mUSDC per winning token.
        </p>
        <div className="mt-4">
          {claimable.length === 0 && claimedNow.length === 0 ? (
            <EmptyState
              title="Nothing claimable right now"
              body={
                <p>
                  When a market you hold winning tokens in resolves, it appears here with a
                  claim action (1 mUSDC per winning token). No resolved winning positions are
                  indexed for this wallet yet.
                </p>
              }
            />
          ) : (
            <>
              {claimable.length > 0 ? (
                <ul className="space-y-2">
                  {claimable.map((p) => {
                    const key = `${p.marketId}-${p.side}`;
                    const state = claims[key];
                    const claiming = state?.phase === "signing" || state?.phase === "verifying";
                    const amountMicro = p.side === "yes" ? p.yesBalance : p.noBalance;
                    return (
                      <li
                        key={key}
                        className="rounded-lg border border-green-400/30 bg-green-400/5 px-4 py-3 text-sm"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <span className="text-slate-100">
                            {marketName(p.marketId)} — {p.side.toUpperCase()} won
                          </span>
                          <span className="flex items-center gap-3">
                            <span className="tabular font-semibold text-green-300">
                              {formatMusdc(amountMicro)} claimable
                            </span>
                            <button
                              type="button"
                              disabled={!client || !publicKey || claiming}
                              onClick={() => void claim(p)}
                              title="Burns all your YES and NO tokens in this market and pays 1 mUSDC per winning token"
                              className="rounded-md bg-green-500 px-3 py-1.5 font-semibold text-white transition-all duration-150 disabled:opacity-50 hover:bg-green-600 active:scale-95"
                            >
                              {state?.phase === "signing"
                                ? "Waiting for your signature…"
                                : state?.phase === "verifying"
                                  ? "Verifying on-chain…"
                                  : "Claim"}
                            </button>
                          </span>
                        </div>
                        {state?.phase === "error" && state.error ? (
                          <p className="mt-2 rounded-md border border-red-400/30 bg-red-400/5 px-3 py-2 text-red-200">
                            {state.error}
                          </p>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              ) : null}
              {claimedNow.length > 0 ? (
                <ul className="mt-3 space-y-2">
                  {claimedNow.map((c) => (
                    <li
                      key={c.signature}
                      className="rounded-lg border border-green-400/40 bg-green-400/5 px-4 py-3 text-sm"
                    >
                      <p className="font-semibold text-green-300">
                        Claimed {formatMusdc(c.amountMicro)} from {marketName(c.marketId)} —{" "}
                        {c.side.toUpperCase()} won ✓
                      </p>
                      <p className="mt-1">
                        <TxLink signature={c.signature} />
                      </p>
                      {c.recordNote ? (
                        <p className="mt-1 text-xs leading-relaxed text-amber-300">
                          {c.recordNote}
                        </p>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : null}
            </>
          )}
          <p className="mt-2 text-xs text-slate-500">
            Claiming calls the pm-AMM&apos;s claimWinnings from your own wallet. A claim
            only appears for a resolved market where you hold winning tokens, and the
            transaction is verified on-chain before it is recorded.
          </p>
        </div>
      </section>

      {/* Trade history */}
      <section>
        <h2 className="text-lg font-bold text-slate-50">Trade history</h2>
        <p className="mt-1 text-sm text-slate-400">
          {trades.length > 0 ? (
            <>
              {originalTrades.length} original trade{originalTrades.length === 1 ? "" : "s"} ·{" "}
              {copiedTrades.length} copied trade{copiedTrades.length === 1 ? "" : "s"}
            </>
          ) : (
            "Only verified on-chain trades recorded through MirrorMarkets appear here."
          )}
        </p>
        <div className="mt-4">
          {trades.length === 0 ? (
            <EmptyState
              title="No trade history yet"
              body={<p>Your verified trades will appear here with their Solscan links.</p>}
            />
          ) : (
            <ul className="space-y-2">
              {trades.map((t) => (
                <li
                  key={t.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-500/20 bg-[#0B1220] px-4 py-3 text-sm"
                >
                  <span className="text-slate-200">
                    <Link href={`/market/${t.marketId}`} className="font-semibold text-slate-100 hover:text-green-300">
                      {marketName(t.marketId)}
                    </Link>{" "}
                    · <span className={t.side === "yes" ? "text-green-400" : "text-red-400"}>{t.side.toUpperCase()}</span>{" "}
                    <span className="tabular">{formatMusdc(t.amountMicro)}</span>
                    {t.isCopy ? (
                      <span className="ml-2 rounded-full border border-green-400/30 bg-green-400/10 px-2 py-0.5 text-xs text-green-300">
                        copy
                      </span>
                    ) : null}
                  </span>
                  <span className="flex items-center gap-3 text-xs text-slate-500">
                    <span>{new Date(t.createdAt).toLocaleString()}</span>
                    <TxLink signature={t.signature} />
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}
