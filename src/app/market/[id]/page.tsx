"use client";

import { use } from "react";
import Link from "next/link";
import { useMarkets } from "@/hooks/useMarkets";
import { useBalances } from "@/hooks/useBalances";
import { useOracleMarket } from "@/hooks/useOracleMarket";
import { useWallet } from "@/components/WalletProvider";
import { TradeTicket } from "@/components/TradeTicket";
import { Disclaimer } from "@/components/Disclaimer";
import { EmptyState } from "@/components/EmptyState";
import { AccountLink } from "@/components/TxLink";
import { OracleSettlementPanel } from "@/components/OracleSettlementPanel";
import { ResolutionReceipt } from "@/components/ResolutionReceipt";
import { ResolutionBadge } from "@/components/OracleBadge";
import { formatMusdc, formatPrice, formatTimeLeft } from "@/lib/utils/format";
import { cn } from "@/lib/utils/cn";

/**
 * Market detail — question, YES/NO probability, liquidity, resolution
 * authority/rules, expiry countdown, status, and the trade ticket.
 * The disclosure sits directly above the trade ticket (§7.1).
 */
export default function MarketDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const { markets, loading, error, refresh } = useMarkets();
  const { publicKey } = useWallet();

  const market =
    markets.find((m) => String(m.marketId) === id) ??
    markets.find((m) => m.pda.toBase58() === id);

  const balances = useBalances(
    publicKey,
    market ? { yesMint: market.account.yesMint, noMint: market.account.noMint } : null,
  );

  const oracle = useOracleMarket(market?.marketId ?? 0, market?.pda ?? null);

  if (loading && !market) {
    return <p className="text-sm text-slate-400">Loading market from Devnet…</p>;
  }
  if (error && !market) {
    return (
      <EmptyState
        title="Could not load this market"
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
    );
  }
  if (!market) {
    return (
      <EmptyState
        title="Market not found"
        body={
          <p>
            No market with id “{id}” is listed on Devnet right now. It may have been created
            under a different layout, or the list has not refreshed yet.
          </p>
        }
        action={
          <Link
            href="/discover"
            className="rounded-lg bg-green-500 px-4 py-2.5 text-sm font-semibold text-white hover:bg-green-600"
          >
            Back to Discover
          </Link>
        }
      />
    );
  }

  const secondsLeft = market.endTs - Math.floor(Date.now() / 1000);
  const noPrice = 1 - market.yesPrice;
  const winning = market.account.winningSide;

  return (
    <div className="space-y-8">
      <Link href="/discover" className="text-sm font-semibold text-green-400 hover:text-green-300">
        ← Back to Discover
      </Link>

      <div className="rounded-2xl border border-slate-500/20 bg-[#0B1220] p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <h1 className="max-w-2xl text-3xl font-bold leading-tight tracking-tight text-slate-50">
            {market.name}
          </h1>
          <div className="flex shrink-0 flex-col items-end gap-2">
            <ResolutionBadge isOracle={oracle.isOracle} />
            <span
            className={cn(
              "shrink-0 rounded-full border px-3 py-1 text-xs font-medium capitalize",
              market.status === "active" &&
                "border-green-400/30 bg-green-400/10 text-green-300",
              market.status === "expired" &&
                "border-amber-400/30 bg-amber-400/10 text-amber-300",
              market.status === "resolved" &&
                "border-slate-400/30 bg-slate-400/10 text-slate-300",
            )}
          >
            {market.status}
            {market.status === "resolved" && winning
              ? ` — ${winning === 1 ? "YES" : "NO"} won`
              : ""}
          </span>
          </div>
        </div>

        <div className="mt-5 grid gap-4 sm:grid-cols-2">
          <div className="rounded-xl bg-[#0A1128] px-4 py-3.5">
            <p className="text-xs uppercase tracking-wide text-slate-500">YES price</p>
            <p className="tabular mt-1 text-2xl font-bold text-green-400">
              {formatPrice(market.yesPrice)}
            </p>
          </div>
          <div className="rounded-xl bg-[#0A1128] px-4 py-3.5">
            <p className="text-xs uppercase tracking-wide text-slate-500">NO price</p>
            <p className="tabular mt-1 text-2xl font-bold text-red-400">{formatPrice(noPrice)}</p>
          </div>
        </div>
        <div className="mt-3 flex h-2.5 overflow-hidden rounded-full bg-slate-700/60">
          <div className="bg-green-500" style={{ width: `${market.yesPrice * 100}%` }} />
          <div className="flex-1 bg-red-500/80" />
        </div>

        <dl className="mt-5 grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <dt className="text-slate-500">Liquidity (pool value)</dt>
            <dd className="tabular mt-0.5 font-semibold text-slate-100">
              {formatMusdc(market.liquidityMicro)}
            </dd>
          </div>
          <div>
            <dt className="text-slate-500">Category</dt>
            <dd className="mt-0.5 font-semibold text-slate-100">{market.category}</dd>
          </div>
          <div>
            <dt className="text-slate-500">Expiry</dt>
            <dd className="tabular mt-0.5 font-semibold text-slate-100">
              {market.status === "active"
                ? `${formatTimeLeft(secondsLeft)} left`
                : new Date(market.endTs * 1000).toLocaleString()}
            </dd>
          </div>
          <div>
            <dt className="text-slate-500">Market #{market.marketId}</dt>
            <dd className="mt-0.5 font-mono text-xs text-slate-300">
              {market.pda.toBase58().slice(0, 12)}…
            </dd>
          </div>
        </dl>

        {!oracle.isOracle ? (
          <div className="mt-5 rounded-xl border border-slate-500/20 bg-[#0A1128] px-4 py-3.5 text-sm leading-relaxed">
            <p className="font-semibold text-slate-200">Resolution — creator-controlled</p>
            <p className="mt-1 text-slate-400">
              This market is resolved manually by its creator. There is no oracle and no
              dispute process in this demo. The resolver is{" "}
              <AccountLink address={market.authority} />. Winning YES tokens pay 1 mUSDC each;
              winning NO tokens pay 1 mUSDC each; losing tokens pay nothing.
            </p>
            {market.status === "resolved" ? (
              <p className="mt-1 font-semibold text-slate-200">
                Resolved: {winning === 1 ? "YES" : winning === 2 ? "NO" : "outcome not recorded"}.
              </p>
            ) : null}
          </div>
        ) : (
          <>
            <OracleSettlementPanel
              market={market}
              row={oracle.row}
              chainConfig={oracle.chainConfig}
              chainError={oracle.chainError}
              walletPublicKey={publicKey}
            />
            <ResolutionReceipt
              config={oracle.chainConfig}
              row={oracle.row}
              event={oracle.event}
            />
          </>
        )}

        {publicKey ? (
          <p className="mt-4 text-sm text-slate-400">
            Your position in this market:{" "}
            <span className="tabular font-semibold text-slate-100">
              {formatMusdc(balances.yes)} YES / {formatMusdc(balances.no)} NO
            </span>
            {balances.loading ? " (refreshing…)" : ""}
          </p>
        ) : null}
      </div>

      <Disclaimer dismissible />

      <TradeTicket market={market} />
    </div>
  );
}
