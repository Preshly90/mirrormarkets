/**
 * Market discovery: batched reads, status derivation, sorting.
 * HARD CONSTRAINT #3: all reads are batched; polling is >= 15s and pauses
 * when the tab is hidden (enforced in useMarkets).
 */
import type { MarketAccount, PmAmmClient } from "@pm-amm/sdk";
import { PublicKey } from "@solana/web3.js";
import { marketState, type MarketState } from "./pm-amm-helpers";
import { poolValue } from "@pm-amm/sdk/math";

export type MarketStatus = "active" | "expired" | "resolved";

export interface MarketView {
  pda: PublicKey;
  marketId: number;
  name: string;
  authority: string;
  endTs: number;
  state: MarketState;
  status: MarketStatus;
  /** YES price in [0,1] (1/0 once resolved). */
  yesPrice: number;
  /** Pool value (liquidity) in raw micro-units. NOT volume — volume is not on-chain. */
  liquidityMicro: number;
  category: string;
  account: MarketAccount;
}

export function marketStatus(m: MarketAccount, state: MarketState): MarketStatus {
  if (m.resolved || state.resolved) return "resolved";
  if (state.expired) return "expired";
  return "active";
}

/** On-chain markets carry no category; derive one from the name for display.
 *  Demo markets get an explicit category from the Supabase markets table. */
export function categorizeMarket(name: string): string {
  const n = name.toLowerCase();
  if (/\b(btc|bitcoin|eth|ethereum|sol|solana|crypto|usdc|price|token|coin)\b/.test(n)) return "Crypto";
  if (/\b(nfl|nba|soccer|football|tennis|match|game|championship|super bowl)\b/.test(n)) return "Sports";
  if (/\b(election|president|senate|vote|policy|congress)\b/.test(n)) return "Politics";
  if (/\b(ai|launch|release|iphone|space|nasa|tech)\b/.test(n)) return "Tech";
  return "Other";
}

function toView(pda: PublicKey, account: MarketAccount): MarketView {
  const state = marketState(account);
  const liquidityMicro = Math.round(poolValue(state.price, state.lEff));
  return {
    pda,
    marketId: account.marketId.toNumber(),
    name: new TextDecoder().decode(new Uint8Array(account.name)).replace(/\0/g, "").trim(),
    authority: account.authority.toBase58(),
    endTs: account.endTs.toNumber(),
    state,
    status: marketStatus(account, state),
    yesPrice: state.price,
    liquidityMicro,
    category: categorizeMarket(
      new TextDecoder().decode(new Uint8Array(account.name)).replace(/\0/g, "").trim(),
    ),
    account,
  };
}

/**
 * List all current-layout markets in ONE batched RPC call, then derive status.
 * `fetchAllMarkets(443)` filters to the current Market account layout (443 bytes);
 * devnet also holds ~46 expired test markets, which land in `expired`/`resolved`.
 *
 * Resilience: some devnet markets carry random u64 marketIds above
 * Number.MAX_SAFE_INTEGER (found 2026-12-02: 195 of 2,576 fetched markets).
 * Their BN.toNumber() throws "Number can only safely store up to 53 bits",
 * which used to kill the whole listing — and with it the landing page and
 * POST /api/markets/sync. Each market converts on its own now: an
 * unconvertible market is skipped (logged with its PDA and raw marketId)
 * and the rest still list. Our own markets use safe IDs, so the demo is
 * unaffected; the DB's `market_id bigint` couldn't hold the skipped IDs
 * either (max 9.22e18 < some u64 IDs).
 */
export async function listMarkets(client: PmAmmClient): Promise<MarketView[]> {
  const all = await client.fetchAllMarkets(443);
  const views: MarketView[] = [];
  for (const { publicKey, account } of all) {
    try {
      views.push(toView(publicKey, account));
    } catch (e) {
      console.warn(
        `[listMarkets] skipping market ${publicKey.toBase58()} (marketId ${account.marketId.toString()}): ${(e as Error).message}`,
      );
    }
  }
  // Active first (soonest expiry), then expired, then resolved.
  const rank = (v: MarketView) => (v.status === "active" ? 0 : v.status === "expired" ? 1 : 2);
  return views.sort((a, b) => rank(a) - rank(b) || a.endTs - b.endTs);
}

export function filterMarkets(
  markets: MarketView[],
  opts: { status?: MarketStatus; category?: string; query?: string } = {},
): MarketView[] {
  return markets.filter((m) => {
    if (opts.status && m.status !== opts.status) return false;
    if (opts.category && opts.category !== "All" && m.category !== opts.category) return false;
    if (opts.query && !m.name.toLowerCase().includes(opts.query.toLowerCase())) return false;
    return true;
  });
}
