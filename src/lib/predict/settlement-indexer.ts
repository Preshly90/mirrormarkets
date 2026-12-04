/**
 * Settlement indexer (§5.1) — fills in what the program cannot know.
 *
 * The wrapper writes `settle_signature` as zeros by design (a program
 * cannot know its own transaction signature on-chain) and `settle_slot`
 * from the Clock. The real signature + settler live only in the confirmed
 * settle transaction: the emitted `SettlementEvent` (market_id, market,
 * feed_id, price, expo, publish_time, outcome, settler, fallback) in the
 * transaction logs. This module scans the wrapper program's signatures via
 * `getSignaturesForAddress`, fetches the transactions in batches, parses
 * the SettlementEvent out of the logs, and then:
 *   - upserts `settlement_events` rows (onConflict settle_signature, so a
 *     re-run never duplicates an event),
 *   - fills `oracle_markets.settle_signature` / `settle_slot` — but only
 *     where the row currently has no signature, and only when the event
 *     reconciles against the on-chain OracleMarketConfig,
 *   - reconciles every indexed event against chain truth and FLAGS
 *     mismatches (wrong outcome/price/expo/publish_time/fallback/slot, an
 *     event for an unknown market, a second settle signature for a market)
 *     instead of overwriting on-chain truth.
 *
 * Nothing is ever fabricated: a signature, settler or slot is written only
 * when it was read from a confirmed transaction's logs. A settled market
 * whose settle transaction is not found in the scanned window is reported
 * in `settledWithoutEvent` (informational — the scan is windowed, see
 * below) and keeps its null signature.
 *
 * RPC discipline (devnet public RPC is rate-limited): one
 * `getSignaturesForAddress` call per run, `getTransactions` in batches of
 * 10 with a 250 ms pause between batches, commitment "confirmed". Default
 * window is the 100 most recent program signatures; pass `before` to page
 * deeper. Poll no faster than every 15 s (MARKET_POLL_MS) — and in
 * practice a keeper/manual run every few minutes is plenty: settlements
 * are rare events. The sync-oracle route runs this after the config sync.
 */
import { BN, EventParser, type Idl, type Program } from "@anchor-lang/core";
import { PublicKey, type Connection } from "@solana/web3.js";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  fetchOracleConfigs,
  readOnlySettlementProvider,
  type SettlementEventRow,
} from "./oracle-sync";
import {
  checkedBigIntToNumber,
  getSettlementProgram,
  getSettlementProgramId,
  type OracleMarketConfig,
} from "./oracle";
import type { Database } from "@/lib/supabase/types";

/** Rate-limit-friendly defaults for the devnet public RPC. */
export const SETTLEMENT_INDEXER_SIGNATURE_LIMIT = 100;
export const SETTLEMENT_INDEXER_TX_BATCH_SIZE = 10;
export const SETTLEMENT_INDEXER_BATCH_DELAY_MS = 250;
/** Do not poll faster than this; settlements are rare events. */
export const SETTLEMENT_INDEXER_MIN_POLL_MS = 15_000;

/** One SettlementEvent as parsed from a confirmed transaction's logs. */
export interface ParsedSettlementEvent {
  marketId: number;
  marketPda: string;
  feedId: string;
  /** Observed price, raw integer at `expo` (kept bigint: never truncated). */
  priceRaw: bigint;
  expo: number;
  publishTime: number;
  outcome: "yes" | "no";
  settler: string;
  fallback: boolean;
}

/** A parsed event plus the confirmed transaction it came from. */
export interface IndexedSettlement extends ParsedSettlementEvent {
  signature: string;
  slot: number;
  blockTime: number | null;
}

export interface SettlementMismatch {
  marketId: number;
  signature: string;
  field: string;
  indexedValue: string;
  chainValue: string;
}

export interface SettlementIndexResult {
  scanned: number;
  fetched: number;
  skippedKnown: number;
  skippedFailed: number;
  eventsFound: number;
  eventsInserted: number;
  oracleMarketsUpdated: number;
  /** Events whose log data disagrees with the on-chain config. */
  mismatches: SettlementMismatch[];
  /** Settled on-chain but no event in this scan window and none indexed yet. */
  settledWithoutEvent: number[];
}

export interface SettlementScanOptions {
  /** Max signatures to read per run (default 100). */
  limit?: number;
  /** Paginate older than this signature (getSignaturesForAddress `before`). */
  before?: string;
  /** Only signatures at/after this one (`until`). */
  until?: string;
  /** Signatures already in settlement_events — their txs are not fetched. */
  knownSignatures?: Set<string>;
  /** getTransactions batch size (default 10). */
  txBatchSize?: number;
  /** Pause between tx batches, ms (default 250). */
  batchDelayMs?: number;
  /** Prebuilt program (tests); otherwise built from the connection. */
  program?: Program<Idl>;
}

export interface SettlementIndexOptions extends SettlementScanOptions {
  /** Skip the RPC scan (tests / dry runs that supply events directly). */
  skipScan?: boolean;
}

/** Minimal store the indexer writes to — Supabase in prod, in-memory in tests. */
export interface SettlementIndexStore {
  listKnownSignatures(): Promise<Set<string>>;
  listEventMarketIds(): Promise<Set<number>>;
  listOracleRows(
    marketIds: number[],
  ): Promise<
    Map<number, { settle_signature: string | null; settle_slot: number | null }>
  >;
  insertEvents(rows: SettlementEventRow[]): Promise<void>;
  updateOracleSignature(marketId: number, signature: string, slot: number): Promise<void>;
}

export function createSupabaseSettlementStore(
  sb: SupabaseClient<Database>,
): SettlementIndexStore {
  return {
    async listKnownSignatures() {
      const { data, error } = await sb
        .from("settlement_events")
        .select("settle_signature");
      if (error) throw new Error(`Could not list settlement_events: ${error.message}`);
      return new Set((data ?? []).map((r) => r.settle_signature));
    },
    async listEventMarketIds() {
      const { data, error } = await sb.from("settlement_events").select("market_id");
      if (error) throw new Error(`Could not list settlement_events: ${error.message}`);
      return new Set((data ?? []).map((r) => r.market_id));
    },
    async listOracleRows(marketIds) {
      const out = new Map<
        number,
        { settle_signature: string | null; settle_slot: number | null }
      >();
      if (marketIds.length === 0) return out;
      const { data, error } = await sb
        .from("oracle_markets")
        .select("market_id,settle_signature,settle_slot")
        .in("market_id", marketIds);
      if (error) throw new Error(`Could not list oracle_markets: ${error.message}`);
      for (const row of data ?? []) {
        out.set(row.market_id, {
          settle_signature: row.settle_signature,
          settle_slot: row.settle_slot,
        });
      }
      return out;
    },
    async insertEvents(rows) {
      if (rows.length === 0) return;
      const { error } = await sb
        .from("settlement_events")
        .upsert(rows, { onConflict: "settle_signature" });
      if (error) throw new Error(`Could not upsert settlement_events: ${error.message}`);
    },
    async updateOracleSignature(marketId, signature, slot) {
      const { error } = await sb
        .from("oracle_markets")
        .update({ settle_signature: signature, settle_slot: slot })
        .eq("market_id", marketId);
      if (error) throw new Error(`Could not update oracle_markets: ${error.message}`);
    },
  };
}

// ---- event parsing ---------------------------------------------------------

function asBigInt(value: unknown, field: string): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number") return BigInt(value);
  if (typeof value === "string") return BigInt(value);
  if (value instanceof BN) return BigInt((value as BN).toString());
  throw new Error(`SettlementEvent field ${field} has unexpected type ${typeof value}`);
}

function asCheckedNumber(value: unknown, field: string): number {
  return checkedBigIntToNumber(asBigInt(value, field), field);
}

function asBase58(value: unknown, field: string): string {
  if (typeof value === "string") return value;
  // PublicKey instances stringify via toBase58; raw bytes via constructor.
  if (value !== null && typeof value === "object" && "toBase58" in value) {
    return (value as { toBase58(): string }).toBase58();
  }
  if (Array.isArray(value) || value instanceof Uint8Array || Buffer.isBuffer(value)) {
    return new PublicKey(Buffer.from(value as ArrayLike<number>)).toBase58();
  }
  throw new Error(`SettlementEvent field ${field} has unexpected type ${typeof value}`);
}

function asFeedIdHex(value: unknown): string {
  if (typeof value === "string") {
    return value.startsWith("0x") ? value : `0x${value}`;
  }
  if (Array.isArray(value) || value instanceof Uint8Array || Buffer.isBuffer(value)) {
    return "0x" + Buffer.from(value as ArrayLike<number>).toString("hex");
  }
  throw new Error(`SettlementEvent field feed_id has unexpected type ${typeof value}`);
}

/**
 * Normalise one Anchor-decoded SettlementEvent into the typed view.
 * The Anchor coder returns u64/i64 as BN, pubkeys as PublicKey, feed_id as
 * number[] and the outcome enum as { yes: {} } / { no: {} } (verified
 * against a crafted event in tests/settlement-indexer.test.ts). Every
 * integer conversion is checked — a value past 2^53 throws instead of
 * silently rounding.
 */
export function normalizeSettlementEventData(
  data: Record<string, unknown>,
): ParsedSettlementEvent {
  const outcomeRaw = data.outcome as Record<string, unknown>;
  return {
    marketId: asCheckedNumber(data.marketId ?? data.market_id, "market_id"),
    marketPda: asBase58(data.market ?? data.marketPda, "market"),
    feedId: asFeedIdHex(data.feedId ?? data.feed_id),
    priceRaw: asBigInt(data.price, "price"),
    expo: data.expo as number,
    publishTime: asCheckedNumber(data.publishTime ?? data.publish_time, "publish_time"),
    outcome: outcomeRaw?.yes !== undefined ? "yes" : "no",
    settler: asBase58(data.settler, "settler"),
    fallback: data.fallback as boolean,
  };
}

const PROGRAM_DATA_PREFIX = "Program data: ";

/**
 * Parse every SettlementEvent out of one transaction's log messages.
 * Primary path is Anchor's EventParser (it tracks the invoke stack, so an
 * event is only accepted while the wrapper program itself is executing —
 * the settle tx also invokes the Pyth receiver and pm-AMM). If the parser
 * throws (e.g. a malformed first log line) or yields nothing, fall back to
 * scanning "Program data:" lines and decoding them with the event coder;
 * the SettlementEvent discriminator only matches this program's event.
 */
export function parseSettlementEventsFromLogs(
  program: Program<Idl>,
  logs: string[],
): ParsedSettlementEvent[] {
  const found: ParsedSettlementEvent[] = [];
  try {
    const parser = new EventParser(getSettlementProgramId(), program.coder);
    for (const ev of parser.parseLogs(logs)) {
      if (ev.name !== "settlementEvent") continue;
      found.push(normalizeSettlementEventData(ev.data as Record<string, unknown>));
    }
    if (found.length > 0) return found;
  } catch {
    /* fall through to the direct scan below */
  }
  for (const line of logs) {
    if (!line.startsWith(PROGRAM_DATA_PREFIX)) continue;
    const decoded = program.coder.events.decode(
      line.slice(PROGRAM_DATA_PREFIX.length),
    );
    if (!decoded || decoded.name !== "settlementEvent") continue;
    found.push(normalizeSettlementEventData(decoded.data as Record<string, unknown>));
  }
  return found;
}

// ---- reconciliation --------------------------------------------------------

// Compare one indexed event against the on-chain config (truth). Returns
// every disagreement; an empty list means the event reconciles cleanly.
// A mismatch never overwrites the config — the event row is still recorded
// (it faithfully says what the transaction log said) but the oracle_markets
// signature/slot are left untouched and the mismatch is reported.
export function reconcileSettlementEvent(
  event: ParsedSettlementEvent,
  slot: number,
  config: OracleMarketConfig | null,
): SettlementMismatch[] {
  const mismatches: SettlementMismatch[] = [];
  const mismatch = (field: string, indexed: string, chain: string) => {
    mismatches.push({
      marketId: event.marketId,
      signature: "",
      field,
      indexedValue: indexed,
      chainValue: chain,
    });
  };
  if (!config) {
    mismatch("market_id", String(event.marketId), "no OracleMarketConfig on-chain");
    return mismatches;
  }
  if (config.status !== "settled") {
    mismatch("status", "settled (event emitted)", config.status);
  }
  const chainOutcome = config.finalOutcome ?? "null";
  if (chainOutcome !== event.outcome) {
    mismatch("outcome", event.outcome, chainOutcome);
  }
  if (config.finalPriceRaw !== null && config.finalPriceRaw !== undefined) {
    if (config.finalPriceRaw !== event.priceRaw) {
      mismatch("price_raw", event.priceRaw.toString(), config.finalPriceRaw.toString());
    }
  }
  if (config.finalExpo !== null && config.finalExpo !== undefined) {
    if (config.finalExpo !== event.expo) {
      mismatch("expo", String(event.expo), String(config.finalExpo));
    }
  }
  if (config.finalPublishTime !== null && config.finalPublishTime !== undefined) {
    if (config.finalPublishTime !== event.publishTime) {
      mismatch("publish_time", String(event.publishTime), String(config.finalPublishTime));
    }
  }
  if (config.fallback !== event.fallback) {
    mismatch("fallback", String(event.fallback), String(config.fallback));
  }
  if (config.settleSlot !== null && config.settleSlot !== undefined) {
    if (config.settleSlot !== slot) {
      mismatch("settle_slot", String(slot), String(config.settleSlot));
    }
  }
  return mismatches;
}

/** Build the settlement_events row for an indexed event (checked). */
export function settlementEventRowFromParsed(
  event: IndexedSettlement,
): SettlementEventRow {
  return {
    market_id: event.marketId,
    settle_signature: event.signature,
    settle_slot: event.slot,
    observed_price_raw: checkedBigIntToNumber(event.priceRaw, "observed_price_raw"),
    observed_expo: event.expo,
    observed_at: new Date(event.publishTime * 1000).toISOString(),
    outcome: event.outcome,
    fallback: event.fallback,
    settler: event.settler,
  };
}

// ---- RPC scan ---------------------------------------------------------------

interface MinimalTxResponse {
  slot: number;
  blockTime?: number | null;
  meta?: { err?: unknown; logMessages?: string[] | null } | null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Scan the wrapper program's recent signatures and parse SettlementEvents
 * out of the confirmed transactions. Skips failed transactions and
 * signatures already indexed (their txs are never fetched). Batched
 * `getTransactions` calls (10 per batch, 250 ms apart) keep the devnet
 * public RPC under its rate limit. Only values read from confirmed
 * transactions are returned — nothing is fabricated.
 */
export async function scanSettlementTransactions(
  connection: Pick<Connection, "getSignaturesForAddress" | "getTransactions">,
  opts: SettlementScanOptions = {},
): Promise<{
  events: IndexedSettlement[];
  scanned: number;
  fetched: number;
  skippedKnown: number;
  skippedFailed: number;
}> {
  const programId = getSettlementProgramId();
  const program =
    opts.program ??
    getSettlementProgram(
      readOnlySettlementProvider(connection as unknown as Connection),
    );
  const limit = opts.limit ?? SETTLEMENT_INDEXER_SIGNATURE_LIMIT;
  const sigInfos = await connection.getSignaturesForAddress(
    programId,
    { limit, before: opts.before, until: opts.until },
    "confirmed",
  );
  const scanned = sigInfos.length;
  const known = opts.knownSignatures ?? new Set<string>();
  let skippedKnown = 0;
  let skippedFailed = 0;
  const toFetch: string[] = [];
  for (const info of sigInfos) {
    if (info.err) {
      skippedFailed += 1;
      continue;
    }
    if (known.has(info.signature)) {
      skippedKnown += 1;
      continue;
    }
    toFetch.push(info.signature);
  }

  const events: IndexedSettlement[] = [];
  const batchSize = opts.txBatchSize ?? SETTLEMENT_INDEXER_TX_BATCH_SIZE;
  const delayMs = opts.batchDelayMs ?? SETTLEMENT_INDEXER_BATCH_DELAY_MS;
  let fetched = 0;
  for (let i = 0; i < toFetch.length; i += batchSize) {
    if (i > 0 && delayMs > 0) await sleep(delayMs);
    const batch = toFetch.slice(i, i + batchSize);
    const txs = (await connection.getTransactions(batch, {
      commitment: "confirmed",
      maxSupportedTransactionVersion: 0,
    })) as unknown as (MinimalTxResponse | null)[];
    fetched += batch.length;
    txs.forEach((tx, j) => {
      if (!tx || tx.meta?.err) {
        if (tx?.meta?.err) skippedFailed += 1;
        return;
      }
      const logs = tx.meta?.logMessages ?? [];
      if (logs.length === 0) return;
      for (const parsed of parseSettlementEventsFromLogs(program, logs)) {
        events.push({
          ...parsed,
          signature: batch[j] as string,
          slot: tx.slot,
          blockTime: tx.blockTime ?? null,
        });
      }
    });
  }
  return { events, scanned, fetched, skippedKnown, skippedFailed };
}

// ---- apply (pure store writes, no RPC) ---------------------------------------

/**
 * Reconcile indexed events against on-chain configs and persist them.
 * Idempotent: an event whose signature is already in settlement_events is
 * not re-inserted, and an oracle_markets row that already carries a
 * signature is never overwritten (a different signature for the same
 * market is flagged as a mismatch instead). Mismatched events are still
 * recorded as event rows — the row says what the transaction log said —
 * but they never touch oracle_markets.
 */
export async function applyIndexedSettlements(
  events: IndexedSettlement[],
  configs: OracleMarketConfig[],
  store: SettlementIndexStore,
): Promise<SettlementIndexResult> {
  const configById = new Map(configs.map((c) => [c.marketId, c]));
  const knownSignatures = await store.listKnownSignatures();
  const eventMarketIds = await store.listEventMarketIds();

  // Dedupe within this run first (same tx scanned twice must not duplicate).
  const seen = new Set<string>();
  const unique: IndexedSettlement[] = [];
  for (const e of events) {
    if (seen.has(e.signature)) continue;
    seen.add(e.signature);
    unique.push(e);
  }

  const oracleRows = await store.listOracleRows([
    ...new Set(unique.map((e) => e.marketId)),
  ]);

  const mismatches: SettlementMismatch[] = [];
  const rowsToInsert: SettlementEventRow[] = [];
  let eventsInserted = 0;
  let oracleMarketsUpdated = 0;

  for (const event of unique) {
    const config = configById.get(event.marketId) ?? null;
    const found = reconcileSettlementEvent(event, event.slot, config);
    for (const m of found) {
      mismatches.push({ ...m, signature: event.signature });
    }
    const alreadyIndexed = knownSignatures.has(event.signature);
    if (!alreadyIndexed) {
      rowsToInsert.push(settlementEventRowFromParsed(event));
      eventsInserted += 1;
    }
    // Fill oracle_markets only for clean events and only where the row
    // currently has no signature. A different existing signature is a
    // second-settle anomaly — flagged whether or not the event otherwise
    // reconciles, and never overwritten.
    const existing = oracleRows.get(event.marketId);
    if (
      existing &&
      existing.settle_signature !== null &&
      existing.settle_signature !== event.signature
    ) {
      mismatches.push({
        marketId: event.marketId,
        signature: event.signature,
        field: "settle_signature",
        indexedValue: event.signature,
        chainValue: `oracle_markets already has ${existing.settle_signature}`,
      });
    } else if (found.length === 0 && existing && existing.settle_signature === null) {
      await store.updateOracleSignature(event.marketId, event.signature, event.slot);
      oracleMarketsUpdated += 1;
      oracleRows.set(event.marketId, {
        settle_signature: event.signature,
        settle_slot: event.slot,
      });
    }
  }

  if (rowsToInsert.length > 0) await store.insertEvents(rowsToInsert);

  const settledWithoutEvent = configs
    .filter(
      (c) =>
        c.status === "settled" &&
        !eventMarketIds.has(c.marketId) &&
        !unique.some((e) => e.marketId === c.marketId),
    )
    .map((c) => c.marketId);

  return {
    scanned: 0,
    fetched: 0,
    skippedKnown: 0,
    skippedFailed: 0,
    eventsFound: unique.length,
    eventsInserted,
    oracleMarketsUpdated,
    mismatches,
    settledWithoutEvent,
  };
}

// ---- orchestrator -------------------------------------------------------------

/**
 * Full indexer run: fetch chain configs, scan recent program transactions
 * for SettlementEvents, reconcile and persist. Safe to run repeatedly.
 * Throws SettlementNotDeployedError while the program is not on devnet
 * (via fetchOracleConfigs); RPC failures propagate to the caller — the
 * sync-oracle route reports them as an indexer error without failing the
 * config sync itself.
 */
export async function indexSettlementEvents(
  connection: Connection,
  sb: SupabaseClient<Database>,
  opts: SettlementIndexOptions = {},
): Promise<SettlementIndexResult> {
  const configs = await fetchOracleConfigs(connection);
  const store = createSupabaseSettlementStore(sb);
  const knownSignatures = await store.listKnownSignatures();
  const scan = opts.skipScan
    ? { events: [], scanned: 0, fetched: 0, skippedKnown: 0, skippedFailed: 0 }
    : await scanSettlementTransactions(connection, {
        ...opts,
        knownSignatures,
      });
  const applied = await applyIndexedSettlements(scan.events, configs, store);
  return {
    ...applied,
    scanned: scan.scanned,
    fetched: scan.fetched,
    skippedKnown: scan.skippedKnown,
    skippedFailed: scan.skippedFailed,
  };
}
