import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { PYTH_FEEDS, type OracleMarketConfig } from "@/lib/predict/oracle";
import type { SettlementEventRow } from "@/lib/predict/oracle-sync";
import {
  buildResolutionReceipt,
  formatScaledInteger,
  oracleRowToConfig,
  receiptToJson,
} from "@/lib/predict/receipt";
import type { Database } from "@/lib/supabase/types";

type OracleMarketRow = Database["public"]["Tables"]["oracle_markets"]["Row"];

const SETTLE_SIG = "5xYPb8VhRzY9qJ3kL2mN4pQ6sT8uV0wX1yZ2aB3cD4eF5gH6iJ7kL8mN9oP0qR1s";
const SETTLER = "11111111111111111111111111111111";

function settledConfig(over: Partial<OracleMarketConfig> = {}): OracleMarketConfig {
  return {
    marketId: 42,
    marketPda: "7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE",
    pythFeedId: PYTH_FEEDS.SOL.feedId,
    oracleProgramId: "rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ",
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

function eventRow(over: Partial<SettlementEventRow> = {}): SettlementEventRow {
  return {
    market_id: 42,
    settle_signature: SETTLE_SIG,
    settle_slot: 123456,
    observed_price_raw: 7_231_000_000,
    observed_expo: -8,
    observed_at: new Date(1_765_000_100 * 1000).toISOString(),
    outcome: "yes",
    fallback: false,
    settler: SETTLER,
    ...over,
  };
}

describe("formatScaledInteger — exact decimal, no floats", () => {
  it("renders raw+expo exactly", () => {
    expect(formatScaledInteger(BigInt(7_231_000_000), -8)).toBe("72.31");
    expect(formatScaledInteger(BigInt(100_000_000), -6)).toBe("100");
    expect(formatScaledInteger(BigInt(1), -8)).toBe("0.00000001");
    expect(formatScaledInteger(BigInt(0), -8)).toBe("0");
    expect(formatScaledInteger(BigInt(5), 2)).toBe("500");
    expect(formatScaledInteger(BigInt(-500), -2)).toBe("-5");
    expect(formatScaledInteger(BigInt(72_310_000), -6)).toBe("72.31");
  });
});

describe("buildResolutionReceipt", () => {
  it("returns null for a pending market — no receipt is invented", () => {
    expect(
      buildResolutionReceipt(
        settledConfig({ status: "pending", finalOutcome: null }),
        null,
      ),
    ).toBeNull();
  });

  it("publishes every chain-sourced field for a settled market", () => {
    const receipt = buildResolutionReceipt(settledConfig(), eventRow(), {
      generatedAt: "2026-12-04T00:00:00.000Z",
    });
    expect(receipt).not.toBeNull();
    expect(receipt?.version).toBe(1);
    expect(receipt?.marketId).toBe(42);
    expect(receipt?.asset).toBe("SOL");
    expect(receipt?.feedId).toBe(PYTH_FEEDS.SOL.feedId);
    expect(receipt?.feedUrl).toBe(PYTH_FEEDS.SOL.url);
    expect(receipt?.operator).toBe("at_or_above");
    // Bigints serialize as strings — no precision loss in the JSON.
    expect(receipt?.targetPrice.microUnits).toBe("100000000");
    expect(receipt?.targetPrice.usd).toBe("100");
    expect(receipt?.outcome).toBe("yes");
    expect(receipt?.fallback).toBe(false);
    expect(receipt?.observedPrice?.raw).toBe("7231000000");
    expect(receipt?.observedPrice?.expo).toBe(-8);
    expect(receipt?.observedPrice?.usd).toBe("72.31");
    expect(receipt?.observedPrice?.publishedAt).toBe(
      new Date(1_765_000_100 * 1000).toISOString(),
    );
    expect(receipt?.settlement.signature).toBe(SETTLE_SIG);
    expect(receipt?.settlement.slot).toBe(123456);
    expect(receipt?.settlement.settler).toBe(SETTLER);
    expect(receipt?.settlement.txUrl).toContain(SETTLE_SIG);
    expect(receipt?.settlement.txUrl).toContain("solscan.io");
    expect(receipt?.settlement.source).toBe("indexed_settlement_event");
    expect(receipt?.warnings).toEqual([]);
  });

  it("never invents confidence: it is labelled not recorded on-chain", () => {
    const receipt = buildResolutionReceipt(settledConfig(), eventRow());
    expect(receipt?.confidence.status).toBe("not_recorded_on_chain");
    expect(receipt?.confidence.value).toBeNull();
    // The enforced bound IS chain-sourced and is shown instead.
    expect(receipt?.confidence.enforcedBoundBps).toBe(200);
    expect(receipt?.confidence.note).toMatch(/not stored on-chain/i);
  });

  it("never invents a verification level: labelled pre-§2.1", () => {
    const receipt = buildResolutionReceipt(settledConfig(), eventRow());
    expect(receipt?.verificationLevel.status).toBe("not_recorded_on_chain");
    expect(receipt?.verificationLevel.value).toBeNull();
    expect(receipt?.verificationLevel.note).toContain("pre-§2.1");
  });

  it("without an indexed event, signature/settler are null and labelled unavailable", () => {
    const receipt = buildResolutionReceipt(settledConfig(), null);
    expect(receipt?.settlement.signature).toBeNull();
    expect(receipt?.settlement.settler).toBeNull();
    expect(receipt?.settlement.txUrl).toBeNull();
    expect(receipt?.settlement.source).toBe("unavailable");
    // Outcome fields still come from the config account.
    expect(receipt?.outcome).toBe("yes");
    expect(receipt?.observedPrice?.usd).toBe("72.31");
  });

  it("keeps config values and warns when the event row disagrees", () => {
    const receipt = buildResolutionReceipt(
      settledConfig(),
      eventRow({ observed_price_raw: 7_000_000_000, outcome: "no" }),
    );
    expect(receipt?.outcome).toBe("yes");
    expect(receipt?.observedPrice?.usd).toBe("72.31");
    expect(receipt?.warnings.length).toBeGreaterThanOrEqual(2);
    expect(receipt?.warnings.join(" ")).toMatch(/disagrees with the on-chain config/);
  });

  it("records the refund honestly: a settled market can never be refunded", () => {
    const receipt = buildResolutionReceipt(settledConfig(), eventRow());
    expect(receipt?.refund.available).toBe(false);
    expect(receipt?.refund.reason).toMatch(/never settle/);
    // Escrow balance was not read for this receipt — recorded as unknown,
    // never invented.
    expect(receipt?.refund.escrowKnown).toBe(false);
    expect(receipt?.refund.escrowBalanceMicro).toBeNull();
  });

  it("records the escrow balance when the caller supplies the live read", () => {
    const receipt = buildResolutionReceipt(settledConfig(), eventRow(), {
      refundEscrowBalanceMicro: BigInt(10_000_000),
    });
    expect(receipt?.refund.available).toBe(false);
    expect(receipt?.refund.escrowKnown).toBe(true);
    expect(receipt?.refund.escrowBalanceMicro).toBe("10000000");
  });

  it("JSON export round-trips with string bigints", () => {
    const receipt = buildResolutionReceipt(settledConfig(), eventRow());
    const parsed = JSON.parse(receiptToJson(receipt as never));
    expect(typeof parsed.targetPrice.microUnits).toBe("string");
    expect(parsed.confidence.value).toBeNull();
    expect(parsed.verificationLevel.value).toBeNull();
    expect(parsed.refund.available).toBe(false);
  });

  it("falls back to the indexed row when the chain read fails, labelled as cache", () => {
    const row: OracleMarketRow = {
      market_id: 42,
      market_pda: "7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE",
      pyth_feed_id: PYTH_FEEDS.SOL.feedId,
      oracle_program_id: "rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ",
      asset_symbol: "SOL",
      operator: "at_or_above",
      target_price_6dp: 100_000_000,
      expiry_ts: new Date(1_765_000_000 * 1000).toISOString(),
      observation_policy: "at_expiry",
      observation_window_secs: 3600,
      max_staleness_secs: 300,
      max_conf_bps: 200,
      settle_timeout_secs: 604800,
      status: "settled",
      observed_price_raw: 7_231_000_000,
      observed_expo: -8,
      observed_at: new Date(1_765_000_100 * 1000).toISOString(),
      outcome: "yes",
      fallback: false,
      settle_signature: null,
      settle_slot: 123456,
      creator_wallet: SETTLER,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    const receipt = buildResolutionReceipt(
      oracleRowToConfig(row),
      eventRow(),
      { configSource: "indexed_cache" },
    );
    expect(receipt?.configSource).toBe("indexed_cache");
    expect(receipt?.observedPrice?.usd).toBe("72.31");
    expect(receipt?.targetPrice.usd).toBe("100");
  });
});

describe("ResolutionReceipt component — honest labels", () => {
  it("labels confidence and verification level as not recorded, never invents them", () => {
    const src = readFileSync("src/components/ResolutionReceipt.tsx", "utf8");
    expect(src).toContain("Not recorded on-chain");
    expect(src).toContain("pre-§2.1");
    expect(src).not.toMatch(/verification level.{0,40}(high|medium|full|verified)/i);
  });

  it("renders a Refund row: settled markets are never refundable", () => {
    const src = readFileSync("src/components/ResolutionReceipt.tsx", "utf8");
    expect(src).toContain("Not available — market settled");
    expect(src).toContain("A settled market can never be refunded");
    expect(src).toContain("receipt.refund.escrowKnown");
  });

  it("is mounted on the market page under the settlement panel", () => {
    const src = readFileSync("src/app/market/[id]/page.tsx", "utf8");
    expect(src).toContain("ResolutionReceipt");
    expect(src.indexOf("ResolutionReceipt")).toBeGreaterThan(
      src.indexOf("OracleSettlementPanel"),
    );
  });
});
