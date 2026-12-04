import { describe, expect, it } from "vitest";
import { Connection, PublicKey } from "@solana/web3.js";
import { BN } from "@anchor-lang/core";
import {
  getSettlementProgram,
  getSettlementProgramId,
  type OracleMarketConfig,
} from "@/lib/predict/oracle";
import { readOnlySettlementProvider } from "@/lib/predict/oracle-sync";
import {
  applyIndexedSettlements,
  normalizeSettlementEventData,
  parseSettlementEventsFromLogs,
  reconcileSettlementEvent,
  scanSettlementTransactions,
  settlementEventRowFromParsed,
  type IndexedSettlement,
  type SettlementIndexStore,
} from "@/lib/predict/settlement-indexer";
import { PYTH_FEEDS } from "@/lib/predict/oracle";
import type { Program, Idl } from "@anchor-lang/core";

const WRAPPER = getSettlementProgramId().toBase58();
const RECEIVER = "rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ";
const MARKET_PDA = "7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE";
const SETTLER = "11111111111111111111111111111111";
const SETTLE_SIG = "5xYPb8VhRzY9qJ3kL2mN4pQ6sT8uV0wX1yZ2aB3cD4eF5gH6iJ7kL8mN9oP0qR1s";

function makeProgram(): Program<Idl> {
  return getSettlementProgram(
    readOnlySettlementProvider(new Connection("https://api.devnet.solana.com")),
  );
}

/** Borsh SettlementEvent bytes (discriminator + fields), base64. */
function buildEventBase64(over: Partial<{
  marketId: bigint;
  market: string;
  feedHex: string;
  price: bigint;
  expo: number;
  publishTime: bigint;
  outcomeYes: boolean;
  settler: string;
  fallback: boolean;
}> = {}): string {
  const v = {
    marketId: BigInt(42),
    market: MARKET_PDA,
    feedHex: PYTH_FEEDS.SOL.feedId.replace(/^0x/, ""),
    price: BigInt(7_231_000_000),
    expo: -8,
    publishTime: BigInt(1_765_000_100),
    outcomeYes: true,
    settler: SETTLER,
    fallback: false,
    ...over,
  };
  const disc = Buffer.from([48, 132, 218, 111, 54, 173, 61, 129]);
  const body = Buffer.alloc(126);
  let o = 0;
  body.writeBigUInt64LE(v.marketId, o); o += 8;
  Buffer.from(new PublicKey(v.market).toBytes()).copy(body, o); o += 32;
  Buffer.from(v.feedHex, "hex").copy(body, o); o += 32;
  body.writeBigInt64LE(v.price, o); o += 8;
  body.writeInt32LE(v.expo, o); o += 4;
  body.writeBigInt64LE(v.publishTime, o); o += 8;
  body.writeUInt8(v.outcomeYes ? 0 : 1, o); o += 1;
  Buffer.from(new PublicKey(v.settler).toBytes()).copy(body, o); o += 32;
  body.writeUInt8(v.fallback ? 1 : 0, o); o += 1;
  return Buffer.concat([disc, body]).toString("base64");
}

/** Realistic settle-tx log shape: receiver post first, wrapper settle with a CPI. */
function settleLogs(b64: string): string[] {
  return [
    `Program ${RECEIVER} invoke [1]`,
    "Program log: Instruction: PostUpdateAtomic",
    `Program ${RECEIVER} success`,
    `Program ${WRAPPER} invoke [1]`,
    "Program log: Instruction: Settle",
    "Program 11111111111111111111111111111111 invoke [2]",
    "Program 11111111111111111111111111111111 success",
    `Program data: ${b64}`,
    `Program ${WRAPPER} success`,
  ];
}

function settledConfig(over: Partial<OracleMarketConfig> = {}): OracleMarketConfig {
  return {
    marketId: 42,
    marketPda: MARKET_PDA,
    pythFeedId: PYTH_FEEDS.SOL.feedId,
    oracleProgramId: RECEIVER,
    assetSymbol: "SOL",
    operator: "at_or_above",
    targetPrice6dp: BigInt(100_000_000),
    expiryTs: 1_765_000_000,
    observationPolicy: "at_expiry",
    observationWindowSecs: 3600,
    maxStalenessSecs: 300,
    maxConfBps: 200,
    settleTimeoutSecs: 604800,
    status: "settled",
    finalPriceRaw: BigInt(7_231_000_000),
    finalExpo: -8,
    finalPublishTime: 1_765_000_100,
    finalOutcome: "yes",
    settleSignature: null,
    settleSlot: 123456,
    fallback: false,
    creatorWallet: SETTLER,
    ...over,
  };
}

function indexedEvent(over: Partial<IndexedSettlement> = {}): IndexedSettlement {
  return {
    marketId: 42,
    marketPda: MARKET_PDA,
    feedId: PYTH_FEEDS.SOL.feedId,
    priceRaw: BigInt(7_231_000_000),
    expo: -8,
    publishTime: 1_765_000_100,
    outcome: "yes",
    settler: SETTLER,
    fallback: false,
    signature: SETTLE_SIG,
    slot: 123456,
    blockTime: 1_765_000_200,
    ...over,
  };
}

/** In-memory SettlementIndexStore for apply tests. */
function memoryStore(): SettlementIndexStore & {
  events: Map<string, unknown>;
  oracle: Map<number, { settle_signature: string | null; settle_slot: number | null }>;
} {
  const events = new Map<string, unknown>();
  const oracle = new Map<
    number,
    { settle_signature: string | null; settle_slot: number | null }
  >([[42, { settle_signature: null, settle_slot: null }]]);
  return {
    events,
    oracle,
    async listKnownSignatures() {
      return new Set(events.keys());
    },
    async listEventMarketIds() {
      return new Set([...events.values()].map((r) => (r as { market_id: number }).market_id));
    },
    async listOracleRows(marketIds) {
      return new Map(marketIds.map((id) => [id, oracle.get(id) ?? { settle_signature: null, settle_slot: null }]));
    },
    async insertEvents(rows) {
      for (const row of rows) events.set(row.settle_signature, row);
    },
    async updateOracleSignature(marketId, signature, slot) {
      oracle.set(marketId, { settle_signature: signature, settle_slot: slot });
    },
  };
}

describe("parseSettlementEventsFromLogs", () => {
  it("decodes the SettlementEvent from a realistic settle-tx log shape", () => {
    const events = parseSettlementEventsFromLogs(makeProgram(), settleLogs(buildEventBase64()));
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({
      marketId: 42,
      marketPda: MARKET_PDA,
      feedId: PYTH_FEEDS.SOL.feedId,
      priceRaw: BigInt(7_231_000_000),
      expo: -8,
      publishTime: 1_765_000_100,
      outcome: "yes",
      settler: SETTLER,
      fallback: false,
    });
  });

  it("decodes a fallback (timeout) settlement with outcome no", () => {
    const events = parseSettlementEventsFromLogs(
      makeProgram(),
      settleLogs(buildEventBase64({ outcomeYes: false, fallback: true })),
    );
    expect(events[0]?.outcome).toBe("no");
    expect(events[0]?.fallback).toBe(true);
  });

  it("returns nothing when no SettlementEvent is in the logs", () => {
    const events = parseSettlementEventsFromLogs(makeProgram(), [
      `Program ${WRAPPER} invoke [1]`,
      "Program log: Instruction: CreateOracleMarket",
      `Program ${WRAPPER} success`,
    ]);
    expect(events).toEqual([]);
  });

  it("falls back to a direct Program-data scan when the log shape breaks the parser", () => {
    // No invoke first line: EventParser throws; the fallback still decodes.
    const events = parseSettlementEventsFromLogs(makeProgram(), [
      `Program data: ${buildEventBase64()}`,
    ]);
    expect(events).toHaveLength(1);
    expect(events[0]?.marketId).toBe(42);
    expect(events[0]?.settler).toBe(SETTLER);
  });

  it("normalize throws loudly on a market id past 2^53 (no silent rounding)", () => {
    expect(() =>
      normalizeSettlementEventData({
        marketId: new BN((BigInt(2) ** BigInt(53) + BigInt(1)).toString()),
        market: MARKET_PDA,
        feedId: Array.from(Buffer.from(PYTH_FEEDS.SOL.feedId.replace(/^0x/, ""), "hex")),
        price: new BN("100"),
        expo: -8,
        publishTime: new BN("100"),
        outcome: { yes: {} },
        settler: SETTLER,
        fallback: false,
      }),
    ).toThrow(RangeError);
  });
});

describe("settlementEventRowFromParsed", () => {
  it("builds the event row with signature, settler and slot from the tx", () => {
    const row = settlementEventRowFromParsed(indexedEvent());
    expect(row.market_id).toBe(42);
    expect(row.settle_signature).toBe(SETTLE_SIG);
    expect(row.settle_slot).toBe(123456);
    expect(row.settler).toBe(SETTLER);
    expect(row.observed_price_raw).toBe(7_231_000_000);
    expect(row.outcome).toBe("yes");
  });

  it("throws loudly on a price past 2^53", () => {
    expect(() =>
      settlementEventRowFromParsed(indexedEvent({ priceRaw: BigInt(2) ** BigInt(53) + BigInt(1) })),
    ).toThrow(RangeError);
  });
});

describe("reconcileSettlementEvent", () => {
  it("is clean when the event matches the on-chain config exactly", () => {
    expect(
      reconcileSettlementEvent(indexedEvent(), 123456, settledConfig()),
    ).toEqual([]);
  });

  it("flags a price mismatch (and names the field)", () => {
    const mismatches = reconcileSettlementEvent(
      indexedEvent({ priceRaw: BigInt(7_000_000_000) }),
      123456,
      settledConfig(),
    );
    expect(mismatches.map((m) => m.field)).toContain("price_raw");
  });

  it("flags outcome, slot and fallback mismatches", () => {
    const mismatches = reconcileSettlementEvent(
      indexedEvent({ outcome: "no", fallback: true }),
      999,
      settledConfig(),
    );
    expect(mismatches.map((m) => m.field)).toEqual(
      expect.arrayContaining(["outcome", "settle_slot", "fallback"]),
    );
  });

  it("flags an event for a market with no config on-chain (orphan)", () => {
    const mismatches = reconcileSettlementEvent(indexedEvent(), 123456, null);
    expect(mismatches).toHaveLength(1);
    expect(mismatches[0]?.field).toBe("market_id");
  });

  it("flags an event for a config that is not settled", () => {
    const mismatches = reconcileSettlementEvent(
      indexedEvent(),
      123456,
      settledConfig({ status: "pending" }),
    );
    expect(mismatches.map((m) => m.field)).toContain("status");
  });
});

describe("applyIndexedSettlements", () => {
  it("fills signature/settler/slot and creates one event row", async () => {
    const store = memoryStore();
    const result = await applyIndexedSettlements(
      [indexedEvent()],
      [settledConfig()],
      store,
    );
    expect(result.eventsInserted).toBe(1);
    expect(result.oracleMarketsUpdated).toBe(1);
    expect(result.mismatches).toEqual([]);
    expect(store.events.size).toBe(1);
    expect(store.oracle.get(42)).toEqual({
      settle_signature: SETTLE_SIG,
      settle_slot: 123456,
    });
  });

  it("is idempotent: the same event twice (same run and re-run) makes one row", async () => {
    const store = memoryStore();
    const event = indexedEvent();
    const first = await applyIndexedSettlements([event, event], [settledConfig()], store);
    expect(first.eventsInserted).toBe(1);
    expect(store.events.size).toBe(1);
    const second = await applyIndexedSettlements([event], [settledConfig()], store);
    expect(second.eventsInserted).toBe(0);
    expect(second.oracleMarketsUpdated).toBe(0);
    expect(store.events.size).toBe(1);
  });

  it("records a mismatched event row but never touches oracle_markets", async () => {
    const store = memoryStore();
    const result = await applyIndexedSettlements(
      [indexedEvent({ priceRaw: BigInt(7_000_000_000) })],
      [settledConfig()],
      store,
    );
    expect(result.mismatches.length).toBeGreaterThan(0);
    expect(store.events.size).toBe(1); // the log record is still kept
    expect(store.oracle.get(42)?.settle_signature).toBeNull();
    expect(result.oracleMarketsUpdated).toBe(0);
  });

  it("flags a second, different settle signature for a market and never overwrites", async () => {
    const store = memoryStore();
    await applyIndexedSettlements([indexedEvent()], [settledConfig()], store);
    const other = indexedEvent({
      signature: "4xYPb8VhRzY9qJ3kL2mN4pQ6sT8uV0wX1yZ2aB3cD4eF5gH6iJ7kL8mN9oP0qR1s",
      slot: 123457,
    });
    const result = await applyIndexedSettlements([other], [settledConfig()], store);
    expect(result.mismatches.map((m) => m.field)).toContain("settle_signature");
    expect(store.oracle.get(42)?.settle_signature).toBe(SETTLE_SIG);
  });

  it("lists settled configs with no event found in the scan", async () => {
    const store = memoryStore();
    const result = await applyIndexedSettlements([], [settledConfig()], store);
    expect(result.settledWithoutEvent).toEqual([42]);
    const after = await applyIndexedSettlements(
      [indexedEvent()],
      [settledConfig()],
      store,
    );
    expect(after.settledWithoutEvent).toEqual([]);
  });
});

describe("scanSettlementTransactions", () => {
  it("skips failed and already-known signatures, parses events from the rest", async () => {
    const program = makeProgram();
    const goodTx = {
      slot: 123456,
      blockTime: 1_765_000_200,
      meta: { err: null, logMessages: settleLogs(buildEventBase64()) },
    };
    const failedTx = {
      slot: 123457,
      blockTime: 1_765_000_201,
      meta: { err: "err", logMessages: settleLogs(buildEventBase64()) },
    };
    const calls: string[][] = [];
    const connection = {
      getSignaturesForAddress: async () => [
        { signature: SETTLE_SIG, slot: 123456, err: null, memo: null, blockTime: 1_765_000_200 },
        { signature: "known-sig", slot: 123450, err: null, memo: null, blockTime: 1_765_000_100 },
        { signature: "failed-sig", slot: 123457, err: "err", memo: null, blockTime: 1_765_000_201 },
        { signature: "failed-tx-sig", slot: 123458, err: null, memo: null, blockTime: 1_765_000_202 },
      ],
      getTransactions: async (sigs: string[]) => {
        calls.push(sigs);
        return sigs.map((s) => (s === SETTLE_SIG ? goodTx : failedTx));
      },
    };
    const result = await scanSettlementTransactions(
      connection as never,
      { program, knownSignatures: new Set(["known-sig"]), batchDelayMs: 0 },
    );
    expect(result.scanned).toBe(4);
    expect(result.skippedKnown).toBe(1);
    expect(result.skippedFailed).toBe(2); // err entry + err tx
    expect(result.events).toHaveLength(1);
    expect(result.events[0]?.signature).toBe(SETTLE_SIG);
    expect(result.events[0]?.settler).toBe(SETTLER);
    expect(result.events[0]?.slot).toBe(123456);
    // Only the two unknown, non-failed signatures were fetched.
    expect(calls.flat()).toEqual([SETTLE_SIG, "failed-tx-sig"]);
  });
});
