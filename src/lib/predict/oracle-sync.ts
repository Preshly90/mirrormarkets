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
  checkedBigIntToNumber,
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

/**
 * Map a chain OracleMarketConfig to its oracle_markets row.
 *
 * §5.2: target/observed prices are converted with checkedBigIntToNumber —
 * a value that does not fit in a JS safe integer throws RangeError instead
 * of silently losing precision in the index.
 *
 * The `existing` row is the already-indexed signature/slot for this market
 * (written by the settlement indexer, settlement-indexer.ts). The program
 * writes settle_signature as zeros, so a settled config NEVER carries a
 * real signature — without the carry-over, every sync would upsert null
 * over the indexed signature the indexer had just filled in. When the
 * config has no signature, the indexed values survive; when it ever does
 * carry one, the chain value wins.
 */
export function oracleConfigToRow(
  config: OracleMarketConfig,
  existing?: { settle_signature: string | null; settle_slot: number | null } | null,
): OracleMarketRow {
  return {
    market_id: config.marketId,
    market_pda: config.marketPda,
    pyth_feed_id: config.pythFeedId,
    oracle_program_id: config.oracleProgramId || PYTH_RECEIVER_PROGRAM_ID.toBase58(),
    asset_symbol: config.assetSymbol,
    operator: config.operator,
    target_price_6dp: checkedBigIntToNumber(config.targetPrice6dp, "target_price_6dp"),
    expiry_ts: new Date(config.expiryTs * 1000).toISOString(),
    observation_policy: config.observationPolicy,
    observation_window_secs: config.observationWindowSecs,
    max_staleness_secs: config.maxStalenessSecs,
    max_conf_bps: config.maxConfBps,
    settle_timeout_secs: config.settleTimeoutSecs,
    status: config.status,
    observed_price_raw:
      config.finalPriceRaw !== null && config.finalPriceRaw !== undefined
        ? checkedBigIntToNumber(config.finalPriceRaw, "observed_price_raw")
        : null,
    observed_expo: config.finalExpo ?? null,
    observed_at:
      config.finalPublishTime !== null && config.finalPublishTime !== undefined
        ? new Date(config.finalPublishTime * 1000).toISOString()
        : null,
    outcome: config.finalOutcome ?? null,
    fallback: config.fallback,
    settle_signature: config.settleSignature ?? existing?.settle_signature ?? null,
    settle_slot: config.settleSlot ?? existing?.settle_slot ?? null,
    creator_wallet: config.creatorWallet,
  };
}

/**
 * Map a settled chain config to its settlement_events row (the audit trail).
 * Returns null when the market has not settled on-chain — no event is
 * invented for a pending market — and also when the config carries no real
 * settle signature: the program writes settle_signature as ZEROS (it cannot
 * know its own tx signature), so in practice this path almost never fires.
 * The real event rows are created by the settlement indexer
 * (settlement-indexer.ts), which reads the signature + settler from the
 * confirmed settle transaction's SettlementEvent and upserts on
 * settle_signature. This function stays as the fallback for a config that
 * somehow does carry a signature; its settler stays null because the
 * config account does not store one.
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
        ? checkedBigIntToNumber(config.finalPriceRaw, "observed_price_raw")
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

/**
 * Fetch every OracleMarketConfig from chain, decoded. Shared by the config
 * sync below and the settlement indexer (settlement-indexer.ts), which
 * reconciles indexed events against these configs. Throws
 * SettlementNotDeployedError while the program is not on devnet.
 */
export async function fetchOracleConfigs(
  connection: Connection,
): Promise<OracleMarketConfig[]> {
  if (!(await isSettlementProgramDeployed(connection)))
    throw new SettlementNotDeployedError();
  const provider = readOnlySettlementProvider(connection);
  const program = getSettlementProgram(provider);
  // All wrapper config accounts, decoded by the generated IDL.
  const all = await settlementAccounts(program).oracleMarketConfig.all();
  return all.map(({ account }) =>
    decodeOracleConfigAccount(account as unknown as Record<string, unknown>),
  );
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
  const configs = await fetchOracleConfigs(connection);

  // One batched pm-AMM read for the parent markets rows (same pattern as
  // POST /api/markets/sync).
  const views = await listMarkets(getReadOnlyClient(connection));
  const byPda = new Map(views.map((v) => [v.pda.toBase58(), v]));

  // Already-indexed settle signatures/slots (filled in by the settlement
  // indexer) must survive this upsert — the chain config never carries a
  // real signature, so without the carry-over every sync would null them.
  // A missing row / failed read just means "nothing to carry over".
  const existingSigs = new Map<number, { settle_signature: string | null; settle_slot: number | null }>();
  try {
    const { data } = await sb
      .from("oracle_markets")
      .select("market_id,settle_signature,settle_slot");
    for (const row of data ?? []) {
      existingSigs.set(row.market_id, {
        settle_signature: row.settle_signature,
        settle_slot: row.settle_slot,
      });
    }
  } catch {
    /* carry-over is best-effort; the upsert below still runs */
  }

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
    oracleRows.push(oracleConfigToRow(config, existingSigs.get(config.marketId) ?? null));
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
