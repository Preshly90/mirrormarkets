import { describe, expect, it } from "vitest";
import {
  SettlementNotDeployedError,
  oracleConfigToRow,
  settlementEventRow,
  syncOracleMarketsFromChain,
} from "@/lib/predict/oracle-sync";
import { PYTH_FEEDS, PYTH_RECEIVER_PROGRAM_ID, type OracleMarketConfig } from "@/lib/predict/oracle";

function settledConfig(over: Partial<OracleMarketConfig> = {}): OracleMarketConfig {
  return {
    marketId: 42,
    marketPda: "7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE",
    pythFeedId: PYTH_FEEDS.SOL.feedId,
    oracleProgramId: PYTH_RECEIVER_PROGRAM_ID.toBase58(),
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
    settleSignature: "5xYPb8VhRzY9qJ3kL2mN4pQ6sT8uV0wX1yZ2aB3cD4eF5gH6iJ7kL8mN9oP0qR1s",
    settleSlot: 123456,
    fallback: false,
    creatorWallet: "11111111111111111111111111111111",
    ...over,
  };
}

describe("oracleConfigToRow", () => {
  it("maps a settled chain config to the oracle_markets row", () => {
    const row = oracleConfigToRow(settledConfig());
    expect(row.market_id).toBe(42);
    expect(row.market_pda).toBe("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE");
    expect(row.pyth_feed_id).toBe(PYTH_FEEDS.SOL.feedId);
    expect(row.oracle_program_id).toBe(PYTH_RECEIVER_PROGRAM_ID.toBase58());
    expect(row.operator).toBe("at_or_above");
    expect(row.target_price_6dp).toBe(100_000_000);
    expect(row.expiry_ts).toBe(new Date(1_765_000_000 * 1000).toISOString());
    expect(row.status).toBe("settled");
    expect(row.observed_price_raw).toBe(7_231_000_000);
    expect(row.observed_expo).toBe(-8);
    expect(row.observed_at).toBe(new Date(1_765_000_100 * 1000).toISOString());
    expect(row.outcome).toBe("yes");
    expect(row.fallback).toBe(false);
    expect(row.settle_slot).toBe(123456);
  });

  it("maps a pending config with null settlement fields", () => {
    const row = oracleConfigToRow(
      settledConfig({
        status: "pending",
        finalPriceRaw: null,
        finalExpo: null,
        finalPublishTime: null,
        finalOutcome: null,
        settleSignature: null,
        settleSlot: null,
      }),
    );
    expect(row.status).toBe("pending");
    expect(row.observed_price_raw).toBeNull();
    expect(row.observed_expo).toBeNull();
    expect(row.observed_at).toBeNull();
    expect(row.outcome).toBeNull();
    expect(row.settle_signature).toBeNull();
    expect(row.settle_slot).toBeNull();
  });

  it("flags a fallback settlement", () => {
    const row = oracleConfigToRow(settledConfig({ fallback: true, finalOutcome: "no" }));
    expect(row.fallback).toBe(true);
    expect(row.outcome).toBe("no");
  });

  it("throws loudly (§5.2) on a target price past 2^53 instead of rounding it", () => {
    expect(() =>
      oracleConfigToRow(settledConfig({ targetPrice6dp: BigInt(2) ** BigInt(53) + BigInt(1) })),
    ).toThrow(RangeError);
  });

  it("carries over the indexed settle signature when the config has none (§5.1)", () => {
    // The program writes settle_signature as zeros, so a settled config
    // never carries one — without the carry-over, every sync would upsert
    // null over the signature the indexer had just filled in.
    const row = oracleConfigToRow(settledConfig({ settleSignature: null, settleSlot: null }), {
      settle_signature: "5xYPb8VhRzY9qJ3kL2mN4pQ6sT8uV0wX1yZ2aB3cD4eF5gH6iJ7kL8mN9oP0qR1s",
      settle_slot: 123456,
    });
    expect(row.settle_signature).toBe(
      "5xYPb8VhRzY9qJ3kL2mN4pQ6sT8uV0wX1yZ2aB3cD4eF5gH6iJ7kL8mN9oP0qR1s",
    );
    expect(row.settle_slot).toBe(123456);
  });

  it("prefers the chain signature when the config ever carries one", () => {
    const row = oracleConfigToRow(settledConfig(), {
      settle_signature: "other-signature",
      settle_slot: 1,
    });
    expect(row.settle_signature).toBe(settledConfig().settleSignature);
    expect(row.settle_slot).toBe(123456);
  });
});

describe("settlementEventRow", () => {
  it("emits one audit event per settled market", () => {
    const event = settlementEventRow(settledConfig());
    expect(event).not.toBeNull();
    expect(event?.market_id).toBe(42);
    expect(event?.settle_signature).toBe(settledConfig().settleSignature);
    expect(event?.settle_slot).toBe(123456);
    expect(event?.observed_price_raw).toBe(7_231_000_000);
    expect(event?.outcome).toBe("yes");
    expect(event?.fallback).toBe(false);
  });

  it("throws loudly (§5.2) on an observed price past 2^53 instead of rounding it", () => {
    expect(() =>
      settlementEventRow(settledConfig({ finalPriceRaw: BigInt(2) ** BigInt(53) + BigInt(1) })),
    ).toThrow(RangeError);
  });

  it("emits nothing for a pending market — no event is invented", () => {
    expect(
      settlementEventRow(settledConfig({ status: "pending", settleSignature: null })),
    ).toBeNull();
  });

  it("emits nothing for a settled config with no signature (cannot happen on-chain)", () => {
    expect(
      settlementEventRow(settledConfig({ settleSignature: null })),
    ).toBeNull();
  });
});

describe("syncOracleMarketsFromChain guard", () => {
  it("throws SettlementNotDeployedError while the program is not on devnet", async () => {
    const noAccount = { getAccountInfo: async () => null } as never;
    await expect(
      syncOracleMarketsFromChain(noAccount, {} as never),
    ).rejects.toBeInstanceOf(SettlementNotDeployedError);
  });
});
