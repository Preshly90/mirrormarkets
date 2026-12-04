/**
 * Verifiable Resolution Receipt (§6.3) — app-layer, no program change.
 *
 * One receipt per settled oracle market: everything a third party needs to
 * re-verify the outcome without trusting MirrorMarkets — the feed, the
 * rule (operator + target), the observed price with its publish timestamp,
 * the settlement transaction + settler + slot, and the finalized outcome.
 * The receipt is a plain JSON object (bigints serialized as strings, so
 * nothing loses precision in transit); the market page renders it and
 * offers copy/download.
 *
 * HONESTY RULES — two fields are labelled unavailable, never invented:
 * - Confidence: the program DOES validate the Pyth confidence interval at
 *   settle time (conf/price must be within max_conf_bps — that bound IS
 *   in the receipt, chain-sourced), but neither the config account nor the
 *   SettlementEvent stores the observed confidence value, and the ephemeral
 *   price-update account is closed inside the settle transaction. The
 *   settled observation's confidence cannot be recovered from chain data
 *   afterwards, so the receipt says so instead of showing a number.
 * - Verification level: no such concept exists on-chain yet (Phase 2 adds
 *   it, §2.1). Until then the receipt labels it "not recorded on-chain
 *   (pre-§2.1)" rather than inventing a level.
 *
 * Every other field is chain-sourced: the config account (rule + observed
 * price + outcome + fallback) and the indexed SettlementEvent (signature +
 * settler + slot). When the event row is missing (indexer has not run yet),
 * signature/settler/slot are null and the receipt says the source is
 * unavailable — the outcome fields still come from the config account.
 * If the event row disagrees with the config on any field, the receipt
 * keeps the config values (chain truth) and lists the disagreement in
 * `warnings`.
 */
import { PublicKey } from "@solana/web3.js";
import {
  PYTH_FEEDS,
  getSettlementProgramId,
  oracleConfigPda,
  type OracleAsset,
  type OracleMarketConfig,
} from "./oracle";
import { solscanTxUrl } from "@/lib/solana/explorer";
import type { SettlementEventRow } from "./oracle-sync";
import type { Database } from "@/lib/supabase/types";

export const CONFIDENCE_NOT_RECORDED_NOTE =
  "The wrapper program validates the Pyth confidence interval at settle " +
  "time (conf/price must be within max_conf_bps), but the observed " +
  "confidence value is not stored on-chain — neither in the config account " +
  "nor in the SettlementEvent — and the ephemeral price-update account is " +
  "closed inside the settle transaction, so the settled observation's " +
  "confidence cannot be recovered from chain data.";

export const VERIFICATION_LEVEL_NOT_RECORDED_NOTE =
  "No verification level is recorded on-chain (pre-§2.1) — the program " +
  "does not expose one yet. This field will be populated once Phase 2 " +
  "adds it; until then no level is claimed.";

export type UnavailableField = {
  status: "not_recorded_on_chain";
  value: null;
  note: string;
};

export interface ResolutionReceipt {
  version: 1;
  cluster: "devnet";
  /** "chain" when built from the live config account, "indexed_cache" when
   *  the chain read failed and the Supabase row was used instead. */
  configSource: "chain" | "indexed_cache";
  marketId: number;
  marketPda: string;
  configPda: string;
  settlementProgramId: string;
  asset: string;
  feedId: string;
  feedUrl: string | null;
  operator: OracleMarketConfig["operator"];
  targetPrice: { microUnits: string; usd: string };
  expiry: string;
  observationPolicy: OracleMarketConfig["observationPolicy"];
  observationWindowSecs: number;
  maxStalenessSecs: number;
  maxConfBps: number;
  settleTimeoutSecs: number;
  outcome: "yes" | "no" | null;
  fallback: boolean;
  observedPrice: {
    raw: string;
    expo: number;
    usd: string;
    publishedAt: string;
  } | null;
  /** Settled observation's confidence — not recorded on-chain (see note). */
  confidence: UnavailableField & { enforcedBoundBps: number };
  /** Verification level — not recorded on-chain until Phase 2 (§2.1). */
  verificationLevel: UnavailableField;
  /**
   * Refund (§4.2) — a settled market can never be refunded, so this is
   * always `available: false` on a receipt (receipts only exist for
   * settled markets). The escrow balance is recorded when the caller
   * supplies it (live escrow ATA read); otherwise it is null and
   * `escrowKnown` is false — never invented. A settled market's escrow,
   * if one was ever funded, simply never pays out.
   */
  refund: {
    available: false;
    reason: string;
    escrowBalanceMicro: string | null;
    escrowKnown: boolean;
  };
  settlement: {
    signature: string | null;
    slot: number | null;
    settler: string | null;
    txUrl: string | null;
    source: "indexed_settlement_event" | "config_account" | "unavailable";
  };
  /** Event-row vs config disagreements (config values win). Empty normally. */
  warnings: string[];
  generatedAt: string;
}

/**
 * Exact decimal rendering of `raw * 10^expo` — string math only, no
 * floats, so a receipt never rounds the observed price (e.g. raw
 * 7231000000, expo -8 → "72.31"). Trailing fractional zeros are trimmed.
 */
export function formatScaledInteger(raw: bigint, expo: number): string {
  const negative = raw < BigInt(0);
  const digits = (negative ? -raw : raw).toString();
  let out: string;
  if (expo >= 0) {
    if (raw === BigInt(0)) return "0";
    out = digits + "0".repeat(expo);
  } else {
    const point = digits.length + expo;
    if (point > 0) {
      out = `${digits.slice(0, point)}.${digits.slice(point)}`;
    } else {
      out = `0.${"0".repeat(-point)}${digits}`;
    }
    out = out.replace(/\.?0+$/, "").replace(/\.$/, "");
    if (out === "" || out === "-") out = "0";
  }
  return negative && out !== "0" ? `-${out}` : out;
}

/**
 * Build the receipt for a settled market. Returns null when the market has
 * not settled — there is nothing to verify yet, and no receipt is invented
 * for a pending market.
 */
export function buildResolutionReceipt(
  config: OracleMarketConfig,
  event: SettlementEventRow | null,
  opts: {
    generatedAt?: string;
    configSource?: "chain" | "indexed_cache";
    /**
     * Live refund-escrow ATA balance (micro-units) when the caller has
     * read it; omit (or pass null) when it was not read — the receipt
     * then records the escrow as unknown rather than inventing a value.
     */
    refundEscrowBalanceMicro?: bigint | null;
  } = {},
): ResolutionReceipt | null {
  if (config.status !== "settled") return null;

  const feed = (PYTH_FEEDS as Record<string, { url: string } | undefined>)[
    config.assetSymbol as OracleAsset
  ];
  const [configPda] = oracleConfigPda(new PublicKey(config.marketPda));

  const observedPrice =
    config.finalPriceRaw !== null &&
    config.finalPriceRaw !== undefined &&
    config.finalExpo !== null &&
    config.finalExpo !== undefined &&
    config.finalPublishTime !== null &&
    config.finalPublishTime !== undefined
      ? {
          raw: config.finalPriceRaw.toString(),
          expo: config.finalExpo,
          usd: formatScaledInteger(config.finalPriceRaw, config.finalExpo),
          publishedAt: new Date(config.finalPublishTime * 1000).toISOString(),
        }
      : null;

  const warnings: string[] = [];
  if (observedPrice === null) {
    warnings.push("Settled on-chain but the config carries no observed price.");
  }
  if (event) {
    if (
      event.observed_price_raw !== null &&
      event.observed_price_raw !== undefined &&
      config.finalPriceRaw !== null &&
      config.finalPriceRaw !== undefined &&
      BigInt(event.observed_price_raw) !== config.finalPriceRaw
    ) {
      warnings.push(
        `Indexed event price ${event.observed_price_raw} disagrees with the on-chain config ${config.finalPriceRaw}; config value used.`,
      );
    }
    if (
      event.observed_expo !== null &&
      event.observed_expo !== undefined &&
      config.finalExpo !== null &&
      config.finalExpo !== undefined &&
      event.observed_expo !== config.finalExpo
    ) {
      warnings.push(
        `Indexed event exponent ${event.observed_expo} disagrees with the on-chain config ${config.finalExpo}; config value used.`,
      );
    }
    if (event.outcome !== null && event.outcome !== undefined && config.finalOutcome !== null) {
      if (event.outcome !== config.finalOutcome) {
        warnings.push(
          `Indexed event outcome ${event.outcome} disagrees with the on-chain config ${config.finalOutcome}; config value used.`,
        );
      }
    }
    if (event.fallback !== config.fallback) {
      warnings.push(
        `Indexed event fallback ${event.fallback} disagrees with the on-chain config ${config.fallback}; config value used.`,
      );
    }
  }

  const signature = event?.settle_signature ?? config.settleSignature ?? null;
  const slot = event?.settle_slot ?? config.settleSlot ?? null;
  const source =
    event !== null
      ? "indexed_settlement_event"
      : config.settleSignature !== null && config.settleSignature !== undefined
        ? "config_account"
        : "unavailable";

  return {
    version: 1,
    cluster: "devnet",
    configSource: opts.configSource ?? "chain",
    marketId: config.marketId,
    marketPda: config.marketPda,
    configPda: configPda.toBase58(),
    settlementProgramId: getSettlementProgramId().toBase58(),
    asset: config.assetSymbol,
    feedId: config.pythFeedId,
    feedUrl: feed?.url ?? null,
    operator: config.operator,
    targetPrice: {
      microUnits: config.targetPrice6dp.toString(),
      usd: formatScaledInteger(config.targetPrice6dp, -6),
    },
    expiry: new Date(config.expiryTs * 1000).toISOString(),
    observationPolicy: config.observationPolicy,
    observationWindowSecs: config.observationWindowSecs,
    maxStalenessSecs: config.maxStalenessSecs,
    maxConfBps: config.maxConfBps,
    settleTimeoutSecs: config.settleTimeoutSecs,
    outcome: config.finalOutcome ?? null,
    fallback: config.fallback,
    observedPrice,
    confidence: {
      status: "not_recorded_on_chain",
      value: null,
      note: CONFIDENCE_NOT_RECORDED_NOTE,
      enforcedBoundBps: config.maxConfBps,
    },
    verificationLevel: {
      status: "not_recorded_on_chain",
      value: null,
      note: VERIFICATION_LEVEL_NOT_RECORDED_NOTE,
    },
    refund: {
      available: false,
      reason:
        "This market settled, so payouts are final and no refund can ever " +
        "be paid on it — the §4.2 refund path is only for markets that " +
        "never settle.",
      escrowBalanceMicro:
        opts.refundEscrowBalanceMicro !== undefined &&
        opts.refundEscrowBalanceMicro !== null
          ? opts.refundEscrowBalanceMicro.toString()
          : null,
      escrowKnown:
        opts.refundEscrowBalanceMicro !== undefined &&
        opts.refundEscrowBalanceMicro !== null,
    },
    settlement: {
      signature,
      slot,
      settler: event?.settler ?? null,
      txUrl: signature ? solscanTxUrl(signature) : null,
      source,
    },
    warnings,
    generatedAt: opts.generatedAt ?? new Date().toISOString(),
  };
}

/** Canonical JSON export of a receipt (bigints already strings). */
export function receiptToJson(receipt: ResolutionReceipt): string {
  return JSON.stringify(receipt, null, 2);
}

export type OracleMarketRowForReceipt =
  Database["public"]["Tables"]["oracle_markets"]["Row"];

/**
 * Fallback config view built from an indexed oracle_markets row, used only
 * when the live chain read fails (the panel shows the same cache with the
 * same caveat). The receipt records configSource: "indexed_cache" so a
 * verifier can tell it did not come from a live chain read. Numbers in the
 * row are already checked safe integers (the sync path throws otherwise),
 * so the BigInt conversions here cannot lose precision.
 */
export function oracleRowToConfig(row: OracleMarketRowForReceipt): OracleMarketConfig {
  return {
    marketId: row.market_id,
    marketPda: row.market_pda,
    pythFeedId: row.pyth_feed_id,
    oracleProgramId: row.oracle_program_id,
    assetSymbol: row.asset_symbol,
    operator: row.operator,
    targetPrice6dp: BigInt(row.target_price_6dp),
    expiryTs: Math.floor(new Date(row.expiry_ts).getTime() / 1000),
    observationPolicy: row.observation_policy,
    observationWindowSecs: row.observation_window_secs,
    maxStalenessSecs: row.max_staleness_secs,
    maxConfBps: row.max_conf_bps,
    settleTimeoutSecs: row.settle_timeout_secs,
    status: row.status,
    finalPriceRaw:
      row.observed_price_raw !== null && row.observed_price_raw !== undefined
        ? BigInt(row.observed_price_raw)
        : null,
    finalExpo: row.observed_expo ?? null,
    finalPublishTime: row.observed_at
      ? Math.floor(new Date(row.observed_at).getTime() / 1000)
      : null,
    finalOutcome: row.outcome ?? null,
    settleSignature: row.settle_signature ?? null,
    settleSlot: row.settle_slot ?? null,
    fallback: row.fallback,
    creatorWallet: row.creator_wallet,
  };
}
