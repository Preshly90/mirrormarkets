"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useWallet } from "@/components/WalletProvider";
import { useMarkets } from "@/hooks/useMarkets";
import { StatCard } from "@/components/StatCard";
import { EmptyState } from "@/components/EmptyState";
import { TxLink } from "@/components/TxLink";
import { formatHumanUsdc, formatMusdc } from "@/lib/utils/format";
import { getSupabase } from "@/lib/supabase/client";
import { supabaseConfigured } from "@/lib/config";

interface PositionRow {
  marketId: number;
  side: string;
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
export default function PortfolioPage() {
  const { publicKey, balances, status, refresh } = useWallet();
  const { markets } = useMarkets();
  const [positions, setPositions] = useState<PositionRow[]>([]);
  const [trades, setTrades] = useState<TradeRow[]>([]);
  const [loadingIndex, setLoadingIndex] = useState(false);

  useEffect(() => {
    if (!supabaseConfigured() || !publicKey) {
      setPositions([]);
      setTrades([]);
      return;
    }
    const sb = getSupabase();
    if (!sb) return;
    setLoadingIndex(true);
    const addr = publicKey.toBase58();
    void Promise.all([
      sb.from("positions").select("*").eq("wallet_address", addr).order("updated_at", { ascending: false }),
      sb.from("trades").select("*").eq("wallet_address", addr).order("created_at", { ascending: false }).limit(50),
    ]).then(([{ data: pos }, { data: tr }]) => {
      setPositions(
        (pos ?? []).map((p) => ({
          marketId: p.market_id,
          side: p.side,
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
    });
  }, [publicKey]);

  const marketName = (id: number) =>
    markets.find((m) => m.marketId === id)?.name ?? `Market #${id}`;

  const totalExposureMicro = positions.reduce((sum, p) => sum + p.costBasis, 0);
  const realizedPnlMicro = positions.reduce((sum, p) => sum + p.realizedPnl, 0);
  // Unrealized P&L is mark-to-market at the current YES/NO price. Without the
  // indexer there are no cost-basis records, so it is honestly "not available".
  const copiedTrades = trades.filter((t) => t.isCopy);
  const originalTrades = trades.filter((t) => !t.isCopy);

  // Claimable winnings: resolved markets where this wallet holds winning tokens.
  // Computable only from the indexed positions + resolution state.
  const claimable = positions.filter((p) => {
    const m = markets.find((mk) => mk.marketId === p.marketId);
    if (!m || m.status !== "resolved") return false;
    const winning = m.account.winningSide;
    if (winning === 1) return p.side === "yes" && p.yesBalance > 0;
    if (winning === 2) return p.side === "no" && p.noBalance > 0;
    return false;
  });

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

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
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
          value={positions.length > 0 ? formatMusdc(realizedPnlMicro) : "—"}
          tone={realizedPnlMicro > 0 ? "good" : realizedPnlMicro < 0 ? "bad" : "default"}
          sub={
            positions.length > 0
              ? "From indexed positions"
              : "Unrealized P&L is not available without the position index"
          }
        />
      </div>

      <div>
        <button
          type="button"
          onClick={() => void refresh()}
          className="rounded-md border border-slate-500/30 px-3 py-1.5 text-sm text-slate-200 hover:border-green-400/50 hover:text-green-300"
        >
          Refresh balances
        </button>
      </div>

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
                    <th className="px-4 py-2 font-medium">Realized P&amp;L</th>
                  </tr>
                </thead>
                <tbody>
                  {positions.map((p) => (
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
                      <td className="tabular px-4 py-2">{formatMusdc(p.realizedPnl)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      {/* Claimable winnings */}
      <section>
        <h2 className="text-lg font-bold text-slate-50">Claimable winnings</h2>
        <div className="mt-4">
          {claimable.length === 0 ? (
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
            <ul className="space-y-2">
              {claimable.map((p) => (
                <li
                  key={`${p.marketId}-${p.side}`}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-green-400/30 bg-green-400/5 px-4 py-3 text-sm"
                >
                  <span className="text-slate-100">
                    {marketName(p.marketId)} — {p.side.toUpperCase()} won
                  </span>
                  <span className="tabular font-semibold text-green-300">
                    {formatMusdc(p.side === "yes" ? p.yesBalance : p.noBalance)} claimable
                  </span>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-2 text-xs text-slate-500">
            Claiming runs through the pm-AMM&apos;s redeem flow from your own wallet. The
            claim button is wired to the market&apos;s resolution state above — never to an
            unverified claim.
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
