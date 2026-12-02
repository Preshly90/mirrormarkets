/**
 * Oracle sync — chain state into Supabase (display cache only).
 *
 * NEVER accepts settlement data from a client request. The only inputs are
 * on-chain reads: OracleMarketConfig accounts (wrapper program) + the pm-AMM
 * market accounts they point at. A row is upserted only when the chain says
 * so; Supabase never decides an outcome.
 *
 * The pure mappers (oracleConfigToRow / settlementEventRow) are unit-tested
 * in tests/oracle-sync.test.ts without touching a database or RPC node.
 */
import { AnchorProvider } from "@anchor-lang/core";
import { Connection, PublicKey } from "@solana/web3.js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getReadOnlyClient } from "./client";
import { listMarkets } from "./markets";
import {
  PYTH_RECEIVER_PROGRAM_ID,
  decodeOracleConfigAccount,
  getSettlementProgram,
  getSettlementProgramId,
  isSettlementProgramDeployed,
  settlementAccounts,
  type OracleMarketConfig,
} from "./oracle";
import type { Database } from "@/lib/supabase/types";

export type OracleMarketRow =
  Database["public"]["Tables"]["oracle_markets"]["Insert"];
export type SettlementEventRow =
  Database["public"]["Tables"]["settlement_events"]["Insert"];
export type MarketRow = Database["public"]["Tables"]["markets"]["Insert"];

export class SettlementNotDeployedError extends Error {
  constructor() {
    super(
      `Settlement program ${getSettlementProgramId().toBase58()} is not deployed ` +
        "on devnet yet. The program id is known and the IDL is verified against " +
        "the program source, but there are no oracle markets to sync until the " +
        "program worker deploys it.",
    );
    this.name = "SettlementNotDeployedError";
  }
}

/** Map a chain OracleMarketConfig to its oracle_markets row. */
export function oracleConfigToRow(config: OracleMarketConfig): OracleMarketRow {
  return {
    market_id: config.marketId,
    market_pda: config.marketPda,
    pyth_feed_id: config.pythFeedId,
    oracle_program_id: config.oracleProgramId || PYTH_RECEIVER_PROGRAM_ID.toBase58(),
    asset_symbol: config.assetSymbol,
    operator: config.operator,
    target_price_6dp: Number(config.targetPrice6dp),
    expiry_ts: new Date(config.expiryTs * 1000).toISOString(),
    observation_policy: config.observationPolicy,
    observation_window_secs: config.observationWindowSecs,
    max_staleness_secs: config.maxStalenessSecs,
    max_conf_bps: config.maxConfBps,
    settle_timeout_secs: config.settleTimeoutSecs,
    status: config.status,
    observed_price_raw:
      config.finalPriceRaw !== null && config.finalPriceRaw !== undefined
        ? Number(config.finalPriceRaw)
        : null,
    observed_expo: config.finalExpo ?? null,
    observed_at:
      config.finalPublishTime !== null && config.finalPublishTime !== undefined
        ? new Date(config.finalPublishTime * 1000).toISOString()
        : null,
    outcome: config.finalOutcome ?? null,
    fallback: config.fallback,
    settle_signature: config.settleSignature ?? null,
    settle_slot: config.settleSlot ?? null,
    creator_wallet: config.creatorWallet,
  };
}

/**
 * Map a settled chain config to its settlement_events row (the audit trail).
 * Returns null when the market has not settled on-chain — no event is
 * invented for a pending market — and also when the config carries no real
 * settle signature: the program writes settle_signature as ZEROS (it cannot
 * know its own tx signature), so the event row can only be created once the
 * signature is known from the confirmed settle transaction / the emitted
 * SettlementEvent. Until that indexer step exists, settled markets appear
 * in oracle_markets with a null settle_signature and no event row.
 */
export function settlementEventRow(
  config: OracleMarketConfig,
): SettlementEventRow | null {
  if (config.status !== "settled" || !config.settleSignature) return null;
  return {
    market_id: config.marketId,
    settle_signature: config.settleSignature,
    settle_slot: config.settleSlot ?? null,
    observed_price_raw:
      config.finalPriceRaw !== null && config.finalPriceRaw !== undefined
        ? Number(config.finalPriceRaw)
        : null,
    observed_expo: config.finalExpo ?? null,
    observed_at:
      config.finalPublishTime !== null && config.finalPublishTime !== undefined
        ? new Date(config.finalPublishTime * 1000).toISOString()
        : null,
    outcome: config.finalOutcome ?? null,
    fallback: config.fallback,
    settler: null, // the settler is not stored in the config account; the event
    // on-chain carries it — see the settle transaction on Solscan.
  };
}

/** Read-only Anchor provider (no signing) for chain reads. */
export function readOnlySettlementProvider(connection: Connection): AnchorProvider {
  const dummyWallet = {
    publicKey: new PublicKey("11111111111111111111111111111111"),
    signTransaction: async () => {
      throw new Error("Read-only settlement provider cannot sign.");
    },
    signAllTransactions: async () => {
      throw new Error("Read-only settlement provider cannot sign.");
    },
  };
  return new AnchorProvider(connection, dummyWallet, { commitment: "confirmed" });
}

export interface OracleSyncResult {
  synced: number;
  settled: number;
  marketIds: number[];
}

/**
 * Fetch every OracleMarketConfig from chain and upsert oracle_markets +
 * settlement_events (plus the parent markets rows, so the FK always holds).
 * Throws SettlementNotDeployedError while the program is not on devnet.
 */
export async function syncOracleMarketsFromChain(
  connection: Connection,
  sb: SupabaseClient<Database>,
): Promise<OracleSyncResult> {
  if (!(await isSettlementProgramDeployed(connection)))
    throw new SettlementNotDeployedError();
  const provider = readOnlySettlementProvider(connection);
  const program = getSettlementProgram(provider);
  // All wrapper config accounts, decoded by the generated IDL.
  const all = await settlementAccounts(program).oracleMarketConfig.all();
  const configs: OracleMarketConfig[] = all.map(({ account }) =>
    decodeOracleConfigAccount(account as unknown as Record<string, unknown>),
  );

  // One batched pm-AMM read for the parent markets rows (same pattern as
  // POST /api/markets/sync).
  const views = await listMarkets(getReadOnlyClient(connection));
  const byPda = new Map(views.map((v) => [v.pda.toBase58(), v]));

  const marketRows: MarketRow[] = [];
  const oracleRows: OracleMarketRow[] = [];
  const eventRows: SettlementEventRow[] = [];
  for (const config of configs) {
    const view = byPda.get(config.marketPda);
    if (view) {
      marketRows.push({
        market_id: view.marketId,
        market_pda: view.pda.toBase58(),
        name: view.name,
        authority: view.authority,
        category: view.category,
        end_ts: new Date(view.endTs * 1000).toISOString(),
        resolved: view.status === "resolved",
        winning_side: view.account.winningSide,
      });
    }
    oracleRows.push(oracleConfigToRow(config));
    const event = settlementEventRow(config);
    if (event) eventRows.push(event);
  }

  if (marketRows.length > 0) {
    const { error } = await sb.from("markets").upsert(marketRows, { onConflict: "market_id" });
    if (error) throw new Error(`Could not upsert markets: ${error.message}`);
  }
  if (oracleRows.length > 0) {
    const { error } = await sb
      .from("oracle_markets")
      .upsert(oracleRows, { onConflict: "market_id" });
    if (error) throw new Error(`Could not upsert oracle_markets: ${error.message}`);
  }
  if (eventRows.length > 0) {
    const { error } = await sb
      .from("settlement_events")
      .upsert(eventRows, { onConflict: "settle_signature" });
    if (error) throw new Error(`Could not upsert settlement_events: ${error.message}`);
  }
  return {
    synced: oracleRows.length,
    settled: eventRows.length,
    marketIds: oracleRows.map((r) => r.market_id),
  };
}
