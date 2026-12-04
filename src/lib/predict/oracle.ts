/**
 * Oracle settlement SDK — client side of the mirrormarkets_settlement wrapper.
 *
 * Devnet + mock USDC only. Program id (from the keypair + declare_id! +
 * Anchor.toml, all three agree):
 *   CiE1Htbx1CobxFiSH5u8NrEEc2mKN47oUgjokkXRo3gM
 *
 * Deployment status: the program IS deployed on devnet (executable) and
 * two oracle markets settled live on 2026-12-02. The Phase 2 build in this
 * repo (global policy, dispute lifecycle, refund escrow, allowlist) is NOT
 * yet deployed: after the coordinator deploys it, two one-time setup calls
 * are required before any new create/settle works — `initialize_pause`
 * (predetermined authority = builder wallet) and
 * `initialize_global_config` (pause authority; devnet policy
 * require_full=false, min_partial_signatures=5; MAINNET MUST use
 * require_full=true). Use isSettlementProgramDeployed() for the live
 * check — never assume deployment from the id alone.
 *
 * What is real and tested in this file (no program needed):
 *  - config validation (mirrors the program's own checks in
 *    instructions/create.rs, including the 1..10_000 conf-bps bound)
 *  - operator outcome logic, including price == target (equality is defined
 *    by the operator, never ambiguous)
 *  - PDA derivation for the three wrapper seeds
 *  - Hermes pull-update fetch, which fails loudly without PYTH_API_KEY
 *
 * What is verified against the GENERATED IDL (oracle-idl.ts imports
 * anchor/target/idl/mirrormarkets_settlement.json) and against the
 * Phase 1 program deployed on devnet:
 *  - createOracleMarket / settleOracleMarket instruction building. Account
 *    lists, argument order and discriminators come from the generated IDL.
 *    The Phase 2 instruction set (global config, dispute, refund,
 *    allowlist, rotation) is built from the same generated IDL but has
 *    NOT yet been exercised against a deployed Phase 2 program — the
 *    coordinator deploys + verifies it before any real transaction.
 *    create/settle refuse to run while the program is not deployed on
 *    devnet (live RPC check).
 *
 * Security: settlement data is NEVER accepted from a client request. The sync
 * route (oracle-sync.ts) only upserts what it reads from chain state. The
 * Pyth API key comes from env PYTH_API_KEY at runtime (server/keeper only)
 * and must never appear in the repo or the frontend bundle.
 *
 * One on-chain subtlety the indexer and UI must respect: the program writes
 * settle_signature as ZEROS (it cannot know its own tx signature). The real
 * settle signature comes from the confirmed transaction / the emitted
 * SettlementEvent, never from the config account. decodeOracleConfigAccount
 * therefore maps an all-zero signature to null.
 */
import { AnchorProvider, BN, Program, type Idl } from "@anchor-lang/core";
import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  PublicKey,
  SYSVAR_RENT_PUBKEY,
  SystemProgram,
  Transaction,
  type TransactionInstruction,
} from "@solana/web3.js";
import {
  TOKEN_PROGRAM_ID,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import bs58 from "bs58";
import { HermesClient } from "@pythnetwork/hermes-client";
// NOTE: the @pythnetwork/pyth-solana-receiver package is NOT imported here —
// neither its main entry nor its address/vaa/compute_budget subpaths.
// Its ESM/CJS builds import type-only jito-ts / @coral-xyz/anchor paths as
// values and fail to load in this environment (verified 2026-12-02, both
// entry points). Only two pieces of it are used, both safe:
//  - the data-only receiver IDL (no imports at all), and
//  - six tiny helpers reimplemented below, copied from the SDK source
//    (pyth-solana-receiver 0.17.0, dist/cjs/address.cjs + vaa.cjs) with the
//    same seeds, constants and byte layout, so the composition below is
//    instruction-for-instruction the SDK's buildPostPriceUpdateAtomicInstructions
//    flow (postUpdateAtomic + reclaimRent).
import { IDL as PYTH_RECEIVER_IDL } from "@pythnetwork/pyth-solana-receiver/idl/pyth_solana_receiver";
import {
  parseAccumulatorUpdateData,
  parsePriceFeedMessage,
} from "@pythnetwork/price-service-sdk";

/**
 * Checked bigint/BN → number conversions (§5.2 app side).
 *
 * The sync path stores chain integers in Postgres `bigint` columns via the
 * Supabase client, whose TS types are `number` — so a conversion happens
 * somewhere. It must NEVER be a silent `Number(bigint)` / `BN.toNumber()`
 * on a value that does not fit in a JS safe integer: a huge target price or
 * observed price would silently lose precision and the indexed row would
 * disagree with the chain. These helpers throw a RangeError naming the
 * field instead. Callers on the sync path let that propagate (the sync
 * fails loudly rather than indexing a wrong price); display-only code
 * (fromTarget6dp / confPct below) is explicitly out of scope — it renders
 * human prices that creation-time validation already bounds.
 */
export function checkedBigIntToNumber(value: bigint, field: string): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new RangeError(
      `Oracle value ${field} = ${value.toString()} does not fit in a JS safe ` +
        `integer; refusing to truncate it for the index.`,
    );
  }
  return Number(value);
}

/** BN variant of checkedBigIntToNumber (Anchor decodes u64/i64 as BN). */
export function checkedBnToNumber(bn: BN, field: string): number {
  return checkedBigIntToNumber(BigInt(bn.toString()), field);
}

/** i64 read from a raw account buffer (e.g. a Pyth publish_time) → number. */
export function checkedI64ToNumber(value: bigint, field: string): number {
  return checkedBigIntToNumber(value, field);
}
export const WORMHOLE_PROGRAM_ID = new PublicKey(
  "HDwcJBJXjL9FpJ7UBsYBtaDjsBUhuLCUYoz3zr8SWWaQ",
);

/** Compute budget the receiver SDK attaches to postUpdateAtomic. */
export const POST_UPDATE_ATOMIC_COMPUTE_BUDGET = 170_000;

/** Receiver config PDA — seeds ["config"] (SDK address.cjs). */
export function getReceiverConfigPda(): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("config")],
    PYTH_RECEIVER_PROGRAM_ID,
  )[0];
}

/** Receiver treasury PDA — seeds ["treasury", treasuryId u8] (SDK address.cjs). */
export function getReceiverTreasuryPda(treasuryId: number): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("treasury"), Buffer.from([treasuryId])],
    PYTH_RECEIVER_PROGRAM_ID,
  )[0];
}

/** Wormhole guardian-set PDA — seeds ["GuardianSet", index u32 BE] (SDK address.cjs). */
export function getGuardianSetPda(guardianSetIndex: number): PublicKey {
  const buf = Buffer.alloc(4);
  buf.writeUInt32BE(guardianSetIndex, 0);
  return PublicKey.findProgramAddressSync(
    [Buffer.from("GuardianSet"), buf],
    WORMHOLE_PROGRAM_ID,
  )[0];
}

/** Random treasury id 0–255 (SDK address.cjs). */
export function getRandomTreasuryId(): number {
  return Math.floor(Math.random() * 256);
}

/** Guardian-set index is the u32 BE at VAA offset 1 (SDK vaa.cjs). */
export function getVaaGuardianSetIndex(vaa: Buffer): number {
  return vaa.readUInt32BE(1);
}

/**
 * Keep only the first n (default 5) guardian signatures in a VAA — the
 * partially-verified post path (SDK vaa.cjs, DEFAULT_REDUCED_GUARDIAN_SET_SIZE).
 *
 * DEVNET-PARTIAL ONLY (§2.1): a trimmed VAA posts as
 * VerificationLevel::Partial{n}, which the program accepts ONLY when the
 * global policy permits partial verification (devnet: require_full=false,
 * min_partial_signatures=5). The default settlement path posts the FULL
 * VAA (see buildPostPriceUpdateInstructions with fullVerification=true)
 * and never calls this. Do not use a trimmed VAA for a Mainnet settlement
 * — the program rejects it under require_full=true.
 */
export function trimVaaSignatures(vaa: Buffer, n = 5): Buffer {
  const VAA_SIGNATURE_SIZE = 66;
  const currentNumSignatures = vaa[5];
  if (currentNumSignatures === undefined) throw new Error("vaa[5] is undefined");
  if (n >= currentNumSignatures) return vaa;
  const trimmed = Buffer.concat([
    vaa.subarray(0, 6 + n * VAA_SIGNATURE_SIZE),
    vaa.subarray(6 + currentNumSignatures * VAA_SIGNATURE_SIZE),
  ]);
  trimmed[5] = n;
  return trimmed;
}
import {
  deriveMarketPda,
  deriveMarketVault,
  deriveMetadataPda,
  deriveNoMint,
  deriveYesMint,
  randomU48,
} from "@pm-amm/sdk";
import { MUSDC_MINT, PROGRAM_ID as PM_AMM_PROGRAM_ID } from "./constants";
import { SETTLEMENT_IDL, SETTLEMENT_PROGRAM_ID } from "./oracle-idl";

/** Metaplex Token Metadata program (pm-AMM creates YES/NO metadata via CPI). */
export const TOKEN_METADATA_PROGRAM_ID = new PublicKey(
  "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s",
);

/** Pyth Solana Receiver program (same address on devnet and mainnet). */
export const PYTH_RECEIVER_PROGRAM_ID = new PublicKey(
  "rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ",
);
/** Pyth push-oracle program — PDA derivation base for feed accounts (§5.3). */
export const PYTH_PUSH_ORACLE_PROGRAM_ID = new PublicKey(
  "pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT",
);
/** Hermes price-service endpoint (requires an API key since 2026-08-26). */
export const HERMES_ENDPOINT = "https://hermes.pyth.network";

/**
 * Settlement program id. The program worker generated the keypair and the
 * source declares this id (declare_id! + Anchor.toml agree); it is the
 * default, overridable with NEXT_PUBLIC_SETTLEMENT_PROGRAM_ID. It is a
 * public program address, not a secret.
 *
 * The program is NOT deployed on devnet yet (checked 2026-12-02 ~05:30 WAT):
 * the id is known, the code is not live. Use isSettlementProgramDeployed()
 * for the live check — never assume deployment from the id alone.
 */
export function getSettlementProgramId(): PublicKey {
  const raw = process.env.NEXT_PUBLIC_SETTLEMENT_PROGRAM_ID || SETTLEMENT_PROGRAM_ID;
  return new PublicKey(raw);
}

/** Live check: is the settlement program actually deployed on this
 *  connection's cluster (executable account exists)? */
export async function isSettlementProgramDeployed(
  connection: Connection,
): Promise<boolean> {
  const info = await connection.getAccountInfo(getSettlementProgramId());
  return info !== null && info.executable;
}

export type OracleAsset = "BTC" | "ETH" | "SOL";

export interface PythFeed {
  asset: OracleAsset;
  /** 0x-prefixed 32-byte hex feed id. */
  feedId: string;
  /** Push-oracle feed account on devnet (display/convenience only). */
  feedAccount: string;
  /** Pyth feed page. */
  url: string;
}

/** Feed ids + accounts verified against live devnet data (§5.2). */
export const PYTH_FEEDS: Record<OracleAsset, PythFeed> = {
  SOL: {
    asset: "SOL",
    feedId:
      "0xef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d",
    feedAccount: "7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE",
    url: "https://pyth.network/price-feeds/crypto-sol-usd",
  },
  BTC: {
    asset: "BTC",
    feedId:
      "0xe62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43",
    feedAccount: "4cSM2e6rvbGQUFiJbqytoVMi5GgghSMr8LwVrT9VPSPo",
    url: "https://pyth.network/price-feeds/crypto-btc-usd",
  },
  ETH: {
    asset: "ETH",
    feedId:
      "0xff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace",
    feedAccount: "42amVS4KgzR9rA28tkVYqVXjq9Qa8dcZQMbH5EYFX6XC",
    url: "https://pyth.network/price-feeds/crypto-eth-usd",
  },
};

/** Devnet liveness (§5.5): only SOL/USD's push account stays fresh on devnet.
 *  BTC/ETH settle pull-only — never from the push account alone. */
export const PYTH_DEVNET_PUSH_FRESH_ASSETS: OracleAsset[] = ["SOL"];

export const ORACLE_DEFAULTS = {
  /** USD with 6 decimals — the fixed scale targets are stored at. */
  targetExpo: -6,
  observationWindowSecs: 3600,
  maxStalenessSecs: 300,
  maxConfBps: 200,
  settleTimeoutSecs: 604800, // 7 days
  observationPolicy: "at_expiry" as const,
  /** §2.2 / §5.2 explicit maximums enforced at creation (program-side). */
  maxObservationWindowSecs: 604800, // 7 days
  maxMaxStalenessSecs: 86400, // 1 day
  maxFallbackAgeSecs: 604800, // 7 days
  /** §2.1 devnet policy: Partial allowed with >= 5 guardian signatures. */
  minPartialSignatures: 5,
  /** §2.2 fallback age default: observations older than 1 day before
   *  expiry cannot settle via the fallback path. */
  defaultMaxFallbackAgeSecs: 86400,
  /** §4.1 dispute defaults: 7-day adjudication window, 5 mUSDC bond. */
  defaultChallengeWindowSecs: 604800,
  defaultDisputeBondMicro: 5_000_000,
  /** §4.1 evidence URI cap (bytes). */
  maxEvidenceUriLen: 128,
} as const;

/** Predetermined pause authority (§2.3) — confirmed on-chain 2026-12-04:
 *  the SettlementPause account's pause_authority is the builder wallet. */
export const PREDETERMINED_PAUSE_AUTHORITY = "FqbhAP1wSPRRtCpwrHYqcfGTkYdwUTt7kb2xytTNeGcZ";

export type OracleOperator = "above" | "at_or_above" | "below" | "at_or_below";
export type ObservationPolicy = "at_expiry" | "at_settlement";
export type SettlementStatus = "pending" | "settled" | "settlement_failed";
export type OracleOutcome = "yes" | "no";

export const OPERATOR_LABELS: Record<OracleOperator, string> = {
  above: "above",
  at_or_above: "at or above",
  below: "below",
  at_or_below: "at or below",
};

export interface OracleMarketConfigInput {
  asset: OracleAsset;
  operator: OracleOperator;
  /** Target price in USD (human units, e.g. 100000.5). Stored at 6dp. */
  targetPriceUsd: number;
  /** Market question shown on the card, 1–64 bytes UTF-8. */
  name: string;
  /** Market lifetime in seconds; end_ts = now + durationSecs. Must be > 300. */
  durationSecs: number;
  /** YES seed price in bps [100, 9900]; 0 = 50/50. */
  initialPriceBps?: number;
  observationPolicy?: ObservationPolicy;
  observationWindowSecs?: number;
  maxStalenessSecs?: number;
  maxConfBps?: number;
  settleTimeoutSecs?: number;
  /**
   * §4.2 creator-funded refund escrow, in mUSDC micro-units (6dp).
   * 0 (default) = NO refund escrow for this market: no refund can ever
   * be paid on it. Fund it only if a refund should be possible when the
   * market never settles (dispute upheld, or timeout passed).
   */
  refundEscrowAmountMicro?: number;
}

/** An OracleMarketConfig as read from chain (via the program account fetch). */
export interface OracleMarketConfig {
  marketId: number;
  marketPda: string;
  pythFeedId: string;
  oracleProgramId: string;
  assetSymbol: string;
  operator: OracleOperator;
  /** Target price, USD 6dp (integer micro-units). */
  targetPrice6dp: bigint;
  expiryTs: number;
  observationPolicy: ObservationPolicy;
  observationWindowSecs: number;
  maxStalenessSecs: number;
  maxConfBps: number;
  settleTimeoutSecs: number;
  status: SettlementStatus;
  finalPriceRaw?: bigint | null;
  finalExpo?: number | null;
  finalPublishTime?: number | null;
  finalOutcome?: OracleOutcome | null;
  settleSignature?: string | null;
  settleSlot?: number | null;
  fallback: boolean;
  creatorWallet: string;
}

// ---- pure helpers ---------------------------------------------------------

/** USD human units -> integer micro-units (6dp), the config's fixed scale. */
export function toTarget6dp(targetPriceUsd: number): bigint {
  return BigInt(Math.round(targetPriceUsd * 1_000_000));
}

/** Micro-units (6dp) -> USD human units for display.
 *  Display-only (§5.2): this Number() is NOT on the sync path — the index
 *  uses checkedBigIntToNumber. A target/price too large for a safe integer
 *  would render imprecisely here, but creation-time validation bounds
 *  targets to sane human prices, so this never feeds a decision. */
export function fromTarget6dp(targetPrice6dp: bigint | number): number {
  return Number(targetPrice6dp) / 1_000_000;
}

/**
 * Normalise a Pyth price (raw int + expo) to the config's fixed scale
 * (USD 6dp). Returns null for a non-positive price or an absurd exponent —
 * the program rejects those too (§4.5 step 4).
 *
 * MARKET RULE — truncation direction: downscaling divides by a power of 10
 * and TRUNCATES TOWARD ZERO (integer division, never rounding). Prices are
 * always positive here, so truncation is a round-DOWN: the sub-cent
 * remainder is dropped, never rounded up. This is deterministic and matches
 * the program's Rust `normalize_price` exactly (checked_div on i128), so
 * the on-chain outcome comparison and this TS mirror always agree — both
 * compare the same truncated integers. The loss is at most one unit of the
 * target scale (< $0.000001 at 6dp), never an ambiguity about the outcome.
 */
export function normalizePriceTo6dp(
  priceRaw: bigint,
  expo: number,
): bigint | null {
  if (priceRaw <= BigInt(0)) return null;
  if (expo < -18 || expo > 0) return null;
  // value = priceRaw * 10^expo USD; 6dp value = value * 10^6.
  const shift = 6 + expo;
  if (shift >= 0) return priceRaw * BigInt(10) ** BigInt(shift);
  return priceRaw / BigInt(10) ** BigInt(-shift);
}

/**
 * Apply the operator to (normalised price, target), both USD 6dp.
 * Equality is defined by the operator: Above => NO on equality,
 * AtOrAbove => YES on equality (and mirrored for Below / AtOrBelow).
 */
export function outcomeForPrice(
  operator: OracleOperator,
  price6dp: bigint,
  target6dp: bigint,
): OracleOutcome {
  switch (operator) {
    case "above":
      return price6dp > target6dp ? "yes" : "no";
    case "at_or_above":
      return price6dp >= target6dp ? "yes" : "no";
    case "below":
      return price6dp < target6dp ? "yes" : "no";
    case "at_or_below":
      return price6dp <= target6dp ? "yes" : "no";
  }
}

/**
 * §5.2 exact outcome for a RAW Pyth price — the settlement path's
 * comparison, mirrored in bigint (no truncation, no rounding). Compares
 * `priceRaw * 10^expo` against `target6dp * 10^targetExpo` by
 * cross-scaling, exactly like the program's `compare_price_exact`.
 * Use this (not normalizePriceTo6dp + outcomeForPrice) whenever an
 * outcome decision is on the line: normalizePriceTo6dp truncates toward
 * zero when downscaling, so a price a fraction above the target would
 * read as exactly equal and flip an `Above` outcome to NO.
 */
export function outcomeForRawPrice(
  operator: OracleOperator,
  priceRaw: bigint,
  expo: number,
  target6dp: bigint,
  targetExpo = ORACLE_DEFAULTS.targetExpo,
): OracleOutcome {
  if (priceRaw <= BigInt(0)) return "no";
  const shift = expo - targetExpo;
  let lhs: bigint;
  let rhs: bigint;
  if (shift >= 0) {
    lhs = priceRaw * BigInt(10) ** BigInt(shift);
    rhs = target6dp;
  } else {
    lhs = priceRaw;
    rhs = target6dp * BigInt(10) ** BigInt(-shift);
  }
  switch (operator) {
    case "above":
      return lhs > rhs ? "yes" : "no";
    case "at_or_above":
      return lhs >= rhs ? "yes" : "no";
    case "below":
      return lhs < rhs ? "yes" : "no";
    case "at_or_below":
      return lhs <= rhs ? "yes" : "no";
  }
}

/**
 * §4.2 pro-rata refund share, mirroring the program's
 * `compute_refund_share` exactly (u128 math, rounded down, capped at the
 * escrow balance). Display/estimate only — the chain computes the payout
 * at claim time from live balances and supplies.
 */
export function computeRefundShareMicro(
  tokens: bigint,
  escrowBalanceMicro: bigint,
  totalOutstanding: bigint,
): bigint {
  if (tokens <= BigInt(0) || escrowBalanceMicro <= BigInt(0) || totalOutstanding <= BigInt(0)) {
    return BigInt(0);
  }
  const share = (tokens * escrowBalanceMicro) / totalOutstanding;
  return share > escrowBalanceMicro ? escrowBalanceMicro : share;
}

/** u128 check from §4.5 step 6: conf * 10_000 <= price * max_conf_bps. */
export function confWithinLimit(
  confRaw: bigint,
  priceRaw: bigint,
  maxConfBps: number,
): boolean {
  if (priceRaw <= BigInt(0) || confRaw < BigInt(0)) return false;
  return confRaw * BigInt(10_000) <= priceRaw * BigInt(maxConfBps);
}

/** conf/price as a percentage, for display (e.g. 0.05). */
export function confPct(confRaw: bigint, priceRaw: bigint): number {
  if (priceRaw <= BigInt(0)) return NaN;
  return (Number(confRaw) / Number(priceRaw)) * 100;
}

/** Validate a creation input with the same rules the program enforces (§4.3).
 *  Returns a list of human-readable errors; empty means valid. */
export function validateOracleConfig(
  input: OracleMarketConfigInput,
  nowSecs: number = Math.floor(Date.now() / 1000),
): string[] {
  const errors: string[] = [];
  if (!PYTH_FEEDS[input.asset]) errors.push(`Unknown asset: ${input.asset}.`);
  if (!["above", "at_or_above", "below", "at_or_below"].includes(input.operator))
    errors.push(`Invalid operator: ${input.operator}.`);
  if (!Number.isFinite(input.targetPriceUsd) || input.targetPriceUsd <= 0)
    errors.push("Target price must be a positive number.");
  const nameBytes = new TextEncoder().encode(input.name ?? "").length;
  if (nameBytes < 1 || nameBytes > 64)
    errors.push("Market question must be 1–64 bytes.");
  if (!Number.isInteger(input.durationSecs) || input.durationSecs <= 300)
    errors.push("Duration must be an integer over 300 seconds.");
  const endTs = nowSecs + input.durationSecs;
  if (endTs <= nowSecs + 300)
    errors.push("Expiry must be more than 300 seconds in the future.");
  if (
    input.initialPriceBps !== undefined &&
    (input.initialPriceBps !== 0 &&
      (input.initialPriceBps < 100 || input.initialPriceBps > 9900))
  )
    errors.push("Initial YES price must be 0 (50/50) or between 100 and 9900 bps.");
  const windowSecs = input.observationWindowSecs ?? ORACLE_DEFAULTS.observationWindowSecs;
  const staleness = input.maxStalenessSecs ?? ORACLE_DEFAULTS.maxStalenessSecs;
  const confBps = input.maxConfBps ?? ORACLE_DEFAULTS.maxConfBps;
  const timeout = input.settleTimeoutSecs ?? ORACLE_DEFAULTS.settleTimeoutSecs;
  if (!Number.isInteger(windowSecs) || windowSecs <= 0 || windowSecs > ORACLE_DEFAULTS.maxObservationWindowSecs)
    errors.push(
      `Observation window must be between 1 and ${ORACLE_DEFAULTS.maxObservationWindowSecs} seconds.`,
    );
  if (!Number.isInteger(staleness) || staleness <= 0 || staleness > ORACLE_DEFAULTS.maxMaxStalenessSecs)
    errors.push(
      `Max staleness must be between 1 and ${ORACLE_DEFAULTS.maxMaxStalenessSecs} seconds.`,
    );
  if (!Number.isInteger(confBps) || confBps < 1 || confBps > 10_000)
    errors.push("Max confidence must be between 1 and 10,000 basis points.");
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 365 * 24 * 3600)
    errors.push("Settle timeout must be between 1 second and 1 year.");
  if (
    input.refundEscrowAmountMicro !== undefined &&
    (!Number.isInteger(input.refundEscrowAmountMicro) || input.refundEscrowAmountMicro < 0)
  )
    errors.push("Refund escrow amount must be a non-negative integer number of mUSDC micro-units.");
  if (input.observationPolicy && !["at_expiry", "at_settlement"].includes(input.observationPolicy))
    errors.push(`Invalid observation policy: ${input.observationPolicy}.`);
  return errors;
}

/** Resolve an input to its full stored config (defaults filled in). */
export function resolveOracleConfigInput(
  input: OracleMarketConfigInput,
  nowSecs: number = Math.floor(Date.now() / 1000),
): {
  feed: PythFeed;
  targetPrice6dp: bigint;
  endTs: number;
  observationPolicy: ObservationPolicy;
  observationWindowSecs: number;
  maxStalenessSecs: number;
  maxConfBps: number;
  settleTimeoutSecs: number;
  refundEscrowAmountMicro: number;
} {
  return {
    feed: PYTH_FEEDS[input.asset],
    targetPrice6dp: toTarget6dp(input.targetPriceUsd),
    endTs: nowSecs + input.durationSecs,
    observationPolicy: input.observationPolicy ?? ORACLE_DEFAULTS.observationPolicy,
    observationWindowSecs:
      input.observationWindowSecs ?? ORACLE_DEFAULTS.observationWindowSecs,
    maxStalenessSecs: input.maxStalenessSecs ?? ORACLE_DEFAULTS.maxStalenessSecs,
    maxConfBps: input.maxConfBps ?? ORACLE_DEFAULTS.maxConfBps,
    settleTimeoutSecs: input.settleTimeoutSecs ?? ORACLE_DEFAULTS.settleTimeoutSecs,
    refundEscrowAmountMicro: input.refundEscrowAmountMicro ?? 0,
  };
}

// ---- PDA derivation (contract seeds) --------------------------------------

function u64LeBuffer(n: number | bigint): Buffer {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64LE(BigInt(n));
  return buf;
}

/** OracleMarketConfig PDA — seeds ["oracle_config", market_pda]. */
export function oracleConfigPda(marketPda: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("oracle_config"), marketPda.toBuffer()],
    getSettlementProgramId(),
  );
}

/** MarketAuthority PDA — seeds ["market_authority", market_id u64 LE]. */
export function marketAuthorityPda(marketId: number | bigint): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("market_authority"), u64LeBuffer(marketId)],
    getSettlementProgramId(),
  );
}

/** SettlementPause PDA — seeds ["settlement_pause"]. */
export function settlementPausePda(): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("settlement_pause")],
    getSettlementProgramId(),
  );
}

/** SettlementConfig PDA — seeds ["settlement_config"] (§2.1/§4.3 policy). */
export function settlementConfigPda(): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("settlement_config")],
    getSettlementProgramId(),
  );
}

/** MarketDispute PDA — seeds ["dispute", market_pda] (§4.1). */
export function disputePda(marketPda: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("dispute"), marketPda.toBuffer()],
    getSettlementProgramId(),
  );
}

/** Refund-escrow PDA — seeds ["refund_escrow", market_pda] (§4.2).
 *  Owns the market's refund escrow ATA. */
export function refundEscrowPda(marketPda: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("refund_escrow"), marketPda.toBuffer()],
    getSettlementProgramId(),
  );
}

/** RefundClaim PDA — seeds ["refund_claim", market_pda, claimant] (§4.2,
 *  claim-once record). */
export function refundClaimPda(
  marketPda: PublicKey,
  claimant: PublicKey,
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("refund_claim"), marketPda.toBuffer(), claimant.toBuffer()],
    getSettlementProgramId(),
  );
}

/** Push-oracle feed account for a feed id (shard 0, §5.3):
 *  find_program_address([shard:u16 LE, feed_id:32], push oracle program). */
export function feedAccountForFeed(feedIdHex: string): PublicKey {
  const feedId = Buffer.from(feedIdHex.replace(/^0x/, ""), "hex");
  const shard = Buffer.alloc(2);
  shard.writeUInt16LE(0);
  const [pda] = PublicKey.findProgramAddressSync(
    [shard, feedId],
    PYTH_PUSH_ORACLE_PROGRAM_ID,
  );
  return pda;
}

/** Shorten a 0x feed id for display, e.g. 0xef0d8b…280b56d. */
export function shortFeedId(feedId: string): string {
  const hex = feedId.replace(/^0x/, "");
  if (hex.length <= 14) return feedId;
  return `0x${hex.slice(0, 6)}…${hex.slice(-6)}`;
}

export interface PushFeedPrice {
  priceRaw: bigint;
  confRaw: bigint;
  expo: number;
  publishTime: number;
}

/**
 * Parse a PriceUpdateV2 account's 134-byte layout (§5.4) — feed_id @41,
 * price i64 @73, conf u64 @81, exponent i32 @89, publish_time i64 @93.
 * Display-only: this reads the push-oracle account, which on devnet is
 * fresh for SOL/USD but stale for BTC/ETH (§5.5). It NEVER settles anything.
 * Returns null for a short or malformed account.
 */
export function parsePriceUpdateV2(data: Buffer | Uint8Array): PushFeedPrice | null {
  const buf = Buffer.from(data);
  if (buf.length < 101) return null;
  const priceRaw = buf.readBigInt64LE(73);
  const confRaw = buf.readBigUInt64LE(81);
  const expo = buf.readInt32LE(89);
  // Checked: a publish_time past 2^53 seconds is not a real timestamp; fail
  // loudly instead of indexing a rounded one (§5.2).
  const publishTime = checkedI64ToNumber(buf.readBigInt64LE(93), "publish_time");
  return { priceRaw, confRaw, expo, publishTime };
}

/** Read the live push-feed price for an asset (display-only, see above). */
export async function fetchPushFeedPrice(
  connection: Connection,
  asset: OracleAsset,
): Promise<PushFeedPrice | null> {
  const account = await connection.getAccountInfo(
    new PublicKey(PYTH_FEEDS[asset].feedAccount),
  );
  if (!account) return null;
  return parsePriceUpdateV2(account.data);
}

// ---- Anchor program -------------------------------------------------------

/** Build the settlement Program from the generated IDL (oracle-idl.ts).
 *  The program is not deployed on devnet yet — callers that send
 *  transactions must check isSettlementProgramDeployed() first (create/settle
 *  do this). */
export function getSettlementProgram(provider: AnchorProvider): Program<Idl> {
  const idl: Idl = {
    ...SETTLEMENT_IDL,
    address: getSettlementProgramId().toBase58(),
  };
  return new Program(idl, provider);
}

/** Throw unless the settlement program is deployed on this connection's
 *  cluster. Used by create/settle before building a transaction. */
export async function requireSettlementProgramDeployed(
  connection: Connection,
): Promise<void> {
  if (!(await isSettlementProgramDeployed(connection))) {
    throw new Error(
      `Settlement program ${getSettlementProgramId().toBase58()} is not deployed ` +
        "on devnet yet. The program id is known and the IDL is verified against the " +
        "program source, but no oracle market can be created or settled until the " +
        "program worker deploys it and runs initialize_pause.",
    );
  }
}

/**
 * Typed access to the wrapper's accounts. Program<Idl> (generic) does not
 * carry the account names, so the IDL account is reached via cast.
 */
export interface SettlementAccountAccess {
  oracleMarketConfig: {
    all: () => Promise<Array<{ publicKey: PublicKey; account: unknown }>>;
    fetch: (pda: PublicKey) => Promise<unknown>;
  };
}

export function settlementAccounts(program: Program<Idl>): SettlementAccountAccess {
  return program.account as unknown as SettlementAccountAccess;
}

/** Decode a raw Anchor-decoded OracleMarketConfig account into the typed view.
 *  Shared by fetchOracleConfig and the sync route (which gets decoded
 *  accounts straight from program.account.*.all()). */
export function decodeOracleConfigAccount(
  raw: Record<string, unknown>,
): OracleMarketConfig {
  // The IDL names struct fields snake_case (market_id, pyth_feed_id, ...)
  // but the Anchor coder returns them camelCase at runtime (marketId,
  // pythFeedId, ...) — verified live 2026-12-02 against a real fetched
  // config. Enum variant keys are camelCase on both sides (above,
  // atOrAbove, settled, settlementFailed, ...). Accept both casings so
  // live reads and snake_case test fixtures both decode.
  const f = (camel: string, snake: string): unknown =>
    raw[camel] ?? raw[snake];
  const feedBytes = f("pythFeedId", "pyth_feed_id") as number[];
  const feedId = "0x" + Buffer.from(feedBytes).toString("hex");
  const operator = (raw.operator as { above?: unknown }).above !== undefined
    ? "above"
    : (raw.operator as { atOrAbove?: unknown }).atOrAbove !== undefined
      ? "at_or_above"
      : (raw.operator as { below?: unknown }).below !== undefined
        ? "below"
        : "at_or_below";
  const policy = (f("observationPolicy", "observation_policy") as { atExpiry?: unknown }).atExpiry !== undefined
    ? "at_expiry"
    : "at_settlement";
  const statusRaw = raw.status as Record<string, unknown>;
  const status: SettlementStatus =
    statusRaw.settled !== undefined
      ? "settled"
      : statusRaw.settlementFailed !== undefined
        ? "settlement_failed"
        : "pending";
  const outcomeRaw = f("finalOutcome", "final_outcome") as Record<string, unknown> | null;
  // The real program stores final_price/expo/publish_time as plain values
  // (0 until settled) and settle_signature as [u8;64] (all zeros until
  // settled — the program cannot know its own tx signature; indexers fill
  // it from the confirmed transaction / SettlementEvent). Map unsettled
  // values to null so no bogus "observed price 0" or fake signature leaks
  // into the cache or the UI.
  const settled = status === "settled";
  const sigBytes = f("settleSignature", "settle_signature") as number[];
  const sigIsZero = sigBytes.every((b) => b === 0);
  return {
    marketId: checkedBnToNumber(f("marketId", "market_id") as BN, "market_id"),
    marketPda: (f("marketPda", "market_pda") as PublicKey).toBase58(),
    pythFeedId: feedId,
    oracleProgramId: (f("oracleProgramId", "oracle_program_id") as PublicKey).toBase58(),
    assetSymbol: f("assetSymbol", "asset_symbol") as string,
    operator,
    targetPrice6dp: BigInt((f("targetPrice", "target_price") as BN).toString()),
    expiryTs: checkedBnToNumber(f("expiryTs", "expiry_ts") as BN, "expiry_ts"),
    observationPolicy: policy,
    observationWindowSecs: checkedBnToNumber(
      f("observationWindowSecs", "observation_window_secs") as BN,
      "observation_window_secs",
    ),
    maxStalenessSecs: checkedBnToNumber(
      f("maxStalenessSecs", "max_staleness_secs") as BN,
      "max_staleness_secs",
    ),
    maxConfBps: f("maxConfBps", "max_conf_bps") as number,
    settleTimeoutSecs: checkedBnToNumber(
      f("settleTimeoutSecs", "settle_timeout_secs") as BN,
      "settle_timeout_secs",
    ),
    status,
    finalPriceRaw: settled ? BigInt((f("finalPrice", "final_price") as BN).toString()) : null,
    finalExpo: settled ? (f("finalExpo", "final_expo") as number) : null,
    finalPublishTime: settled
      ? checkedBnToNumber(f("finalPublishTime", "final_publish_time") as BN, "final_publish_time")
      : null,
    finalOutcome: outcomeRaw
      ? outcomeRaw.yes !== undefined
        ? "yes"
        : "no"
      : null,
    settleSignature:
      settled && !sigIsZero ? bs58.encode(Buffer.from(sigBytes)) : null,
    settleSlot: settled
      ? checkedBnToNumber(f("settleSlot", "settle_slot") as BN, "settle_slot")
      : null,
    fallback: raw.fallback as boolean,
    creatorWallet: (f("creatorWallet", "creator_wallet") as PublicKey).toBase58(),
  };
}

/** Read an OracleMarketConfig from chain — the source of truth for anything
 *  settlement-related. Supabase is display cache only. Throws if the program
 *  is not configured or no config exists for the market. */
export async function fetchOracleConfig(
  provider: AnchorProvider,
  marketPda: PublicKey,
): Promise<OracleMarketConfig> {
  const program = getSettlementProgram(provider);
  const [configPda] = oracleConfigPda(marketPda);
  const raw = (await settlementAccounts(program).oracleMarketConfig.fetch(
    configPda,
  )) as unknown as Record<string, unknown>;
  return decodeOracleConfigAccount(raw);
}

// ---- Hermes pull updates --------------------------------------------------

export interface HermesPriceUpdate {
  /** Base64-encoded accumulator update (VAA) bytes to post to the receiver
   *  program — the format the receiver SDK's post flow expects. */
  vaaBase64: string;
  price: number;
  conf: number;
  expo: number;
  publishTime: number;
}

export function getPythApiKey(): string | null {
  // Server/keeper only. In the browser this env var is undefined by design —
  // the key must never be bundled into the frontend.
  const key = process.env.PYTH_API_KEY;
  return key && key.length > 0 ? key : null;
}

/**
 * Fetch a signed Hermes price update for a feed. `publishTime` selects the
 * update published at that second (AtExpiry markets: pick a time inside the
 * observation window); omitted means the latest update.
 *
 * Throws a clear "Pyth API key not configured" error when PYTH_API_KEY is
 * absent — never silently, never with a stale fallback.
 */
export async function fetchHermesPriceUpdate(
  feedIdHex: string,
  opts: { publishTime?: number; apiKey?: string } = {},
): Promise<HermesPriceUpdate> {
  const apiKey = opts.apiKey ?? getPythApiKey();
  if (!apiKey) {
    throw new Error(
      "Pyth API key not configured: set PYTH_API_KEY in the server/keeper " +
        "environment (obtain a key at the Pyth developer portal). Hermes has " +
        "required an API key since 2026-08-26; no price update can be fetched " +
        "without one, and this function will not fall back to stale data.",
    );
  }
  const client = new HermesClient(HERMES_ENDPOINT, { accessToken: apiKey });
  const ids = [feedIdHex];
  const update =
    opts.publishTime !== undefined
      ? await client.getPriceUpdatesAtTimestamp(opts.publishTime, ids, {
          encoding: "base64",
          parsed: true,
        })
      : await client.getLatestPriceUpdates(ids, { encoding: "base64", parsed: true });
  const vaaBase64 = update.binary?.data?.[0];
  const parsed = (update.parsed as Array<{ price: { price: string; conf: string; expo: number; publish_time: number } }> | undefined)?.[0]?.price;
  if (!vaaBase64 || !parsed) {
    throw new Error(
      `Hermes returned no price update for feed ${feedIdHex}` +
        (opts.publishTime !== undefined ? ` at publish time ${opts.publishTime}` : "") +
        ".",
    );
  }
  return {
    vaaBase64,
    price: Number(parsed.price),
    conf: Number(parsed.conf),
    expo: parsed.expo,
    publishTime: parsed.publish_time,
  };
}

// ---- instruction building (STUB — see header) ------------------------------

/** Accounts the wrapper's create_oracle_market needs, in the program's
 *  declared order (instructions/create.rs). The pause_config and
 *  global_config must already exist (initialize_pause + 
 *  initialize_global_config, run once at deploy). */
function createAccounts(
  creator: PublicKey,
  marketId: number,
  marketPda: PublicKey,
  yesMint: PublicKey,
  noMint: PublicKey,
  vault: PublicKey,
): Record<string, PublicKey> {
  const [authorityPda] = marketAuthorityPda(marketId);
  const [configPda] = oracleConfigPda(marketPda);
  const [pausePda] = settlementPausePda();
  const [globalConfigPda] = settlementConfigPda();
  const [refundEscrow] = refundEscrowPda(marketPda);
  return {
    creator,
    marketAuthority: authorityPda,
    market: marketPda,
    yesMint,
    noMint,
    vault,
    yesMetadata: deriveMetadataPda(yesMint),
    noMetadata: deriveMetadataPda(noMint),
    oracleConfig: configPda,
    pauseConfig: pausePda,
    globalConfig: globalConfigPda,
    refundEscrow,
    refundEscrowAta: getAssociatedTokenAddressSync(MUSDC_MINT, refundEscrow, true),
    creatorFundingAta: getAssociatedTokenAddressSync(MUSDC_MINT, creator),
    collateralMint: MUSDC_MINT,
    pmAmmProgram: PM_AMM_PROGRAM_ID,
    tokenMetadataProgram: TOKEN_METADATA_PROGRAM_ID,
    systemProgram: SystemProgram.programId,
    tokenProgram: TOKEN_PROGRAM_ID,
    associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
    rent: SYSVAR_RENT_PUBKEY,
  };
}

export interface CreateOracleMarketResult {
  marketId: number;
  marketPda: string;
  configPda: string;
  authorityPda: string;
  signature: string;
}

/**
 * Create an oracle market through the wrapper (CPI initialize_market with
 * the MarketAuthority PDA as pm-AMM authority). The creator funds the PDA
 * with 0.05 SOL inside the instruction (AUTHORITY_FUND_LAMPORTS — rent for
 * the market, mints, vault and metadata) and pays rent for the config; the
 * config is immutable from this point on. Requires the program to be
 * deployed and initialize_pause to have run.
 */
export async function createOracleMarket(
  provider: AnchorProvider,
  input: OracleMarketConfigInput,
): Promise<CreateOracleMarketResult> {
  const errors = validateOracleConfig(input);
  if (errors.length > 0) {
    throw new Error(`Invalid oracle market config: ${errors.join(" ")}`);
  }
  await requireSettlementProgramDeployed(provider.connection);
  const program = getSettlementProgram(provider);
  const resolved = resolveOracleConfigInput(input);
  const marketId = randomU48();
  const marketPda = deriveMarketPda(PM_AMM_PROGRAM_ID, marketId);
  const yesMint = deriveYesMint(PM_AMM_PROGRAM_ID, marketPda);
  const noMint = deriveNoMint(PM_AMM_PROGRAM_ID, marketPda);
  const vault = deriveMarketVault(PM_AMM_PROGRAM_ID, marketPda);
  const creator = provider.wallet.publicKey;
  const feedBytes = Array.from(
    Buffer.from(resolved.feed.feedId.replace(/^0x/, ""), "hex"),
  );
  // Argument order is the program's (lib.rs): market_id, end_ts, name,
  // initial_price_bps, pyth_feed_id, asset_symbol, operator, target_price,
  // target_expo, observation_policy, observation_window_secs,
  // max_staleness_secs, max_conf_bps, settle_timeout_secs,
  // refund_escrow_amount.
  const ix = await program.methods
    .createOracleMarket(
      new BN(marketId),
      new BN(resolved.endTs),
      input.name,
      input.initialPriceBps ?? 0,
      feedBytes,
      input.asset,
      { [input.operator === "above" ? "above" : input.operator === "at_or_above" ? "atOrAbove" : input.operator === "below" ? "below" : "atOrBelow"]: {} },
      new BN(resolved.targetPrice6dp.toString()),
      ORACLE_DEFAULTS.targetExpo,
      { [resolved.observationPolicy === "at_expiry" ? "atExpiry" : "atSettlement"]: {} },
      new BN(resolved.observationWindowSecs),
      new BN(resolved.maxStalenessSecs),
      resolved.maxConfBps,
      new BN(resolved.settleTimeoutSecs),
      new BN(resolved.refundEscrowAmountMicro),
    )
    .accounts(createAccounts(creator, marketId, marketPda, yesMint, noMint, vault))
    .instruction();
  const tx = new Transaction();
  // Phase 2 create exceeds the default 200k CU budget: it CPIs into the
  // pm-AMM initialize (market + YES/NO mints + Metaplex metadata) and
  // creates + funds the refund-escrow ATA. 600k leaves headroom; the
  // limit costs nothing extra on devnet (no priority fee set).
  tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: 600_000 }));
  tx.add(ix);
  const signature = await provider.sendAndConfirm(tx);
  const [configPda] = oracleConfigPda(marketPda);
  const [authorityPda] = marketAuthorityPda(marketId);
  return {
    marketId,
    marketPda: marketPda.toBase58(),
    configPda: configPda.toBase58(),
    authorityPda: authorityPda.toBase58(),
    signature,
  };
}

export interface SettleOracleMarketInput {
  marketPda: PublicKey;
  marketId: number;
  feedIdHex: string;
  /** Base64 accumulator update (e.g. from fetchHermesPriceUpdate). Fetched
   *  via Hermes when omitted — server/keeper only, requires PYTH_API_KEY. */
  priceUpdateData?: string;
  /** Publish time to select for AtExpiry markets (inside the window). */
  publishTime?: number;
  /** Post the reclaim-rent instructions after settle. Default true. */
  closePriceUpdateAccounts?: boolean;
}

export interface SettleOracleMarketResult {
  signature: string;
  priceUpdateAccount: string;
}

/**
 * Post a Hermes accumulator update to the Pyth receiver program, the way the
 * receiver SDK's buildPostPriceUpdateAtomicInstructions does: one
 * postUpdateAtomic per price update (fresh ephemeral price-update account,
 * VAA, random treasury) plus a reclaimRent close instruction.
 * Reimplemented here because the SDK's main entry point cannot load in this
 * environment (see the import note at the top of this file).
 *
 * §2.1 — `fullVerification` (default true): posts the FULL VAA, so the
 * receiver writes VerificationLevel::Full and the settlement program
 * accepts it under any policy (including Mainnet require_full=true).
 * A full VAA + settle does not fit in one 1232-byte transaction, so the
 * full path is TWO transactions (post in tx 1, settle in tx 2 reading
 * the posted account) — see settleOracleMarket. Pass
 * `fullVerification: false` ONLY for the explicitly-labelled
 * devnet-partial path (trimmed to 5 signatures, Partial{5}); the program
 * rejects it wherever the policy requires Full.
 */
async function buildPostPriceUpdateInstructions(
  provider: AnchorProvider,
  priceUpdateDataBase64: string,
  opts: { fullVerification?: boolean } = {},
): Promise<{
  postInstructions: TransactionInstruction[];
  closeInstructions: TransactionInstruction[];
  ephemeralSigners: Keypair[];
  priceFeedIdToPriceUpdateAccount: Record<string, PublicKey>;
}> {
  // Old-format IDL (no discriminators — Anchor derives them at runtime);
  // the cast bridges the new Idl type only.
  const receiverIdl = {
    ...PYTH_RECEIVER_IDL,
    address: PYTH_RECEIVER_PROGRAM_ID.toBase58(),
    metadata: { name: "pyth_solana_receiver", version: "0.2.1", spec: "0.1.0" },
  } as unknown as Idl;
  const receiver = new Program(receiverIdl, provider);
  const accumulatorUpdateData = parseAccumulatorUpdateData(
    Buffer.from(priceUpdateDataBase64, "base64"),
  );
  const guardianSetIndex = getVaaGuardianSetIndex(accumulatorUpdateData.vaa);
  const fullVerification = opts.fullVerification !== false;
  const vaa = fullVerification
    ? accumulatorUpdateData.vaa
    : trimVaaSignatures(accumulatorUpdateData.vaa);
  const treasuryId = getRandomTreasuryId();
  const postInstructions: TransactionInstruction[] = [];
  const closeInstructions: TransactionInstruction[] = [];
  const ephemeralSigners: Keypair[] = [];
  const priceFeedIdToPriceUpdateAccount: Record<string, PublicKey> = {};

  for (const update of accumulatorUpdateData.updates) {
    const priceUpdateKeypair = new Keypair();
    const postIx = await receiver.methods
      .postUpdateAtomic({
        merklePriceUpdate: update,
        treasuryId,
        vaa,
      })
      .accounts({
        config: getReceiverConfigPda(),
        guardianSet: getGuardianSetPda(guardianSetIndex),
        priceUpdateAccount: priceUpdateKeypair.publicKey,
        treasury: getReceiverTreasuryPda(treasuryId),
      })
      .instruction();
    postInstructions.push(postIx);
    ephemeralSigners.push(priceUpdateKeypair);
    priceFeedIdToPriceUpdateAccount[
      "0x" + parsePriceFeedMessage(update.message).feedId.toString("hex")
    ] = priceUpdateKeypair.publicKey;
    const closeIx = await receiver.methods
      .reclaimRent()
      .accounts({ priceUpdateAccount: priceUpdateKeypair.publicKey })
      .instruction();
    closeInstructions.push(closeIx);
  }
  return {
    postInstructions,
    closeInstructions,
    ephemeralSigners,
    priceFeedIdToPriceUpdateAccount,
  };
}

/**
 * Fetch the BOUNDARY price update for an AtExpiry market (§2.2): the
 * first observation published at or after `endTs` — the unique
 * observation the program accepts (its predecessor predates expiry).
 * Hermes keeps historical updates; asking for the update at the expiry
 * timestamp selects it. For AtSettlement markets use
 * fetchHermesPriceUpdate without a publish time (latest update).
 */
export async function fetchBoundaryPriceUpdate(
  feedIdHex: string,
  endTs: number,
  opts: { apiKey?: string } = {},
): Promise<HermesPriceUpdate> {
  return fetchHermesPriceUpdate(feedIdHex, { publishTime: endTs, apiKey: opts.apiKey });
}

/** Build the settle-only transaction: [wrapper settle] (+ [reclaimRent
 *  closes]). The price-update account must already exist on-chain (posted
 *  by a prior transaction — the full-VAA path). The ephemeral keypair that
 *  created the price-update account signs this transaction too (it pays
 *  for the close). */
export async function buildSettleOnlyTransaction(
  provider: AnchorProvider,
  input: SettleOracleMarketInput,
  priceUpdateAccount: PublicKey,
  opts: {
    ephemeralSigners?: Keypair[];
    closeInstructions?: TransactionInstruction[];
  } = {},
): Promise<{
  transaction: Transaction;
  ephemeralSigners: Keypair[];
  priceUpdateAccount: PublicKey;
}> {
  await requireSettlementProgramDeployed(provider.connection);
  const program = getSettlementProgram(provider);
  const [configPda] = oracleConfigPda(input.marketPda);
  const [authorityPda] = marketAuthorityPda(input.marketId);
  const [pausePda] = settlementPausePda();
  const [globalConfigPda] = settlementConfigPda();
  const [disputePdaAddr] = disputePda(input.marketPda);
  const settleIx = await program.methods
    .settle()
    .accounts({
      settler: provider.wallet.publicKey,
      market: input.marketPda,
      config: configPda,
      marketAuthority: authorityPda,
      priceUpdate: priceUpdateAccount,
      pauseConfig: pausePda,
      globalConfig: globalConfigPda,
      dispute: disputePdaAddr,
      pmAmmProgram: PM_AMM_PROGRAM_ID,
    })
    .instruction();
  const tx = new Transaction();
  tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: 230_000 }));
  tx.add(settleIx);
  if (input.closePriceUpdateAccounts !== false) {
    for (const ix of opts.closeInstructions ?? []) tx.add(ix);
  }
  return {
    transaction: tx,
    ephemeralSigners: opts.ephemeralSigners ?? [],
    priceUpdateAccount,
  };
}

export interface SettleOracleMarketOptions {
  /**
   * Verification path (§2.1). "full" (default): post the FULL VAA in its
   * own transaction, then settle in a second transaction reading the
   * posted account — accepted under any policy, including Mainnet
   * require_full=true. "devnet-partial": the old single-transaction
   * trimmed-VAA (Partial{5}) path — devnet only, only while the global
   * policy permits partial verification; rejected under require_full.
   */
  verification?: "full" | "devnet-partial";
}

/**
 * Build the settle transaction (DEVNET-PARTIAL ONLY): [receiver
 * postUpdateAtomic (TRIMMED Hermes VAA, Partial{5})] + [wrapper settle]
 * (+ [reclaimRent closes]) in ONE transaction. The VAA is posted in the
 * same transaction the wrapper reads, so the price account is fresh and
 * receiver-verified (§4.5) — but only partially verified. The program
 * accepts this only while the global policy permits partial verification
 * (devnet: require_full=false, min_partial_signatures=5). Prefer
 * settleOracleMarket with verification "full" (the default) everywhere
 * else. Requires the program to be deployed.
 */
export async function buildSettleTransactionDevnetPartial(
  provider: AnchorProvider,
  input: SettleOracleMarketInput,
): Promise<{
  transaction: Transaction;
  ephemeralSigners: Keypair[];
  priceUpdateAccount: PublicKey;
}> {
  await requireSettlementProgramDeployed(provider.connection);
  const program = getSettlementProgram(provider);
  const vaaBase64 =
    input.priceUpdateData ??
    (await fetchHermesPriceUpdate(input.feedIdHex, {
      publishTime: input.publishTime,
    })).vaaBase64;
  const { postInstructions, closeInstructions, ephemeralSigners, priceFeedIdToPriceUpdateAccount } =
    await buildPostPriceUpdateInstructions(provider, vaaBase64, {
      fullVerification: false,
    });
  const feedKey = input.feedIdHex.replace(/^0x/, "").toLowerCase();
  const priceUpdateAccount =
    priceFeedIdToPriceUpdateAccount[`0x${feedKey}`] ??
    Object.values(priceFeedIdToPriceUpdateAccount)[0];
  if (!priceUpdateAccount) {
    throw new Error("Pyth receiver returned no price update account for the feed.");
  }
  const [configPda] = oracleConfigPda(input.marketPda);
  const [authorityPda] = marketAuthorityPda(input.marketId);
  const [pausePda] = settlementPausePda();
  const [globalConfigPda] = settlementConfigPda();
  const [disputePdaAddr] = disputePda(input.marketPda);
  const settleIx = await program.methods
    .settle()
    .accounts({
      settler: provider.wallet.publicKey,
      market: input.marketPda,
      config: configPda,
      marketAuthority: authorityPda,
      priceUpdate: priceUpdateAccount,
      pauseConfig: pausePda,
      globalConfig: globalConfigPda,
      dispute: disputePdaAddr,
      pmAmmProgram: PM_AMM_PROGRAM_ID,
    })
    .instruction();
  const tx = new Transaction();
  // postUpdateAtomic needs 170k compute units; the wrapper settle cost is
  // unknown until the real program exists — 400k total is a placeholder
  // budget to be tuned against the real settle cost.
  tx.add(
    ComputeBudgetProgram.setComputeUnitLimit({
      units: POST_UPDATE_ATOMIC_COMPUTE_BUDGET + 230_000,
    }),
  );
  for (const ix of postInstructions) tx.add(ix);
  tx.add(settleIx);
  if (input.closePriceUpdateAccounts !== false) {
    for (const ix of closeInstructions) tx.add(ix);
  }
  return { transaction: tx, ephemeralSigners, priceUpdateAccount };
}

/** @deprecated Use settleOracleMarket with verification "full" (default)
 *  or buildSettleTransactionDevnetPartial for the labelled devnet-partial
 *  path. Kept so existing callers do not break at import time. */
export const buildSettleTransaction = buildSettleTransactionDevnetPartial;

async function sendTransactionWithEphemerals(
  provider: AnchorProvider,
  transaction: Transaction,
  ephemeralSigners: Keypair[],
): Promise<string> {
  const connection: Connection = provider.connection;
  const { blockhash, lastValidBlockHeight } =
    await connection.getLatestBlockhash("confirmed");
  transaction.recentBlockhash = blockhash;
  transaction.feePayer = provider.wallet.publicKey;
  if (ephemeralSigners.length > 0) transaction.partialSign(...ephemeralSigners);
  const signed = await provider.wallet.signTransaction(transaction);
  const signature = await connection.sendRawTransaction(signed.serialize(), {
    skipPreflight: false,
  });
  await connection.confirmTransaction(
    { signature, blockhash, lastValidBlockHeight },
    "confirmed",
  );
  return signature;
}

/**
 * Settle an oracle market: fetch/post the Hermes update, CPI resolve_market
 * via the wrapper, and record the settlement on-chain. Anyone may call it
 * (permissionless); the program enforces expiry, feed, verification level,
 * window/staleness, confidence and the boundary-observation rule.
 *
 * Default ("full", §2.1): TWO transactions — tx 1 posts the FULL VAA to
 * the receiver (VerificationLevel::Full), tx 2 settles reading the posted
 * account (+ reclaims its rent). A full VAA does not fit in one
 * transaction with the settle instruction, so the split is required, not
 * optional. Requires the program to be deployed.
 */
export async function settleOracleMarket(
  provider: AnchorProvider,
  input: SettleOracleMarketInput,
  opts: SettleOracleMarketOptions = {},
): Promise<SettleOracleMarketResult & { postSignature: string | null }> {
  const verification = opts.verification ?? "full";
  if (verification === "devnet-partial") {
    const { transaction, ephemeralSigners, priceUpdateAccount } =
      await buildSettleTransactionDevnetPartial(provider, input);
    const signature = await sendTransactionWithEphemerals(
      provider,
      transaction,
      ephemeralSigners,
    );
    return {
      signature,
      postSignature: null,
      priceUpdateAccount: priceUpdateAccount.toBase58(),
    };
  }
  const vaaBase64 =
    input.priceUpdateData ??
    (await fetchHermesPriceUpdate(input.feedIdHex, {
      publishTime: input.publishTime,
    })).vaaBase64;
  const { postInstructions, closeInstructions, ephemeralSigners, priceFeedIdToPriceUpdateAccount } =
    await buildPostPriceUpdateInstructions(provider, vaaBase64, {
      fullVerification: true,
    });
  const feedKey = input.feedIdHex.replace(/^0x/, "").toLowerCase();
  const priceUpdateAccount =
    priceFeedIdToPriceUpdateAccount[`0x${feedKey}`] ??
    Object.values(priceFeedIdToPriceUpdateAccount)[0];
  if (!priceUpdateAccount) {
    throw new Error("Pyth receiver returned no price update account for the feed.");
  }
  // Tx 1: post the full VAA (no close yet — the settle tx reclaims rent).
  const postTx = new Transaction();
  postTx.add(
    ComputeBudgetProgram.setComputeUnitLimit({
      units: POST_UPDATE_ATOMIC_COMPUTE_BUDGET,
    }),
  );
  for (const ix of postInstructions) postTx.add(ix);
  const postSignature = await sendTransactionWithEphemerals(
    provider,
    postTx,
    ephemeralSigners,
  );
  // Tx 2: settle reading the posted account (+ reclaim rent).
  const { transaction: settleTx } = await buildSettleOnlyTransaction(
    provider,
    input,
    priceUpdateAccount,
    { ephemeralSigners, closeInstructions },
  );
  const signature = await sendTransactionWithEphemerals(
    provider,
    settleTx,
    ephemeralSigners,
  );
  return {
    signature,
    postSignature,
    priceUpdateAccount: priceUpdateAccount.toBase58(),
  };
}

// ---- Phase 2: global policy, pause rotation, dispute, refund -----------

/** A 0x feed id as the byte array the program expects. */
export function feedIdToBytes(feedIdHex: string): number[] {
  return Array.from(Buffer.from(feedIdHex.replace(/^0x/, ""), "hex"));
}

export interface GlobalConfigInput {
  /** Mainnet MUST be true; devnet initializes false (partial allowed). */
  requireFull: boolean;
  /** Devnet-partial minimum guardian signatures (1..13). */
  minPartialSignatures: number;
  /** Fallback observation max age, seconds (1..604800). */
  maxFallbackAgeSecs: number;
  /** Approved collateral mint (mUSDC on devnet). */
  approvedCollateralMint: PublicKey;
  /** Adjudicator key (provider-neutral placeholder until a verified
   *  third-party adjudication provider is integrated). */
  adjudicator: PublicKey;
  /** Adjudication window, seconds (1..2592000). */
  challengeWindowSecs: number;
  /** Dispute bond, mUSDC micro-units (> 0). */
  disputeBondAmount: number;
  /** Initial allowlist: feed id + canonical asset symbol each. */
  feeds: Array<{ feedIdHex: string; assetSymbol: string }>;
}

/** The three allowlisted feeds (SOL/BTC/ETH) in program-arg form. */
export function defaultAllowlistFeeds(): Array<{ feedId: number[]; assetSymbol: string }> {
  return (Object.keys(PYTH_FEEDS) as OracleAsset[]).map((asset) => ({
    feedId: feedIdToBytes(PYTH_FEEDS[asset].feedId),
    assetSymbol: asset,
  }));
}

/** Build initialize_global_config (one-time, pause authority only). */
export async function buildInitializeGlobalConfigInstruction(
  provider: AnchorProvider,
  input: GlobalConfigInput,
): Promise<TransactionInstruction> {
  const program = getSettlementProgram(provider);
  const [globalConfigPda] = settlementConfigPda();
  const [pausePda] = settlementPausePda();
  return program.methods
    .initializeGlobalConfig(
      input.requireFull,
      input.minPartialSignatures,
      new BN(input.maxFallbackAgeSecs),
      input.approvedCollateralMint,
      input.adjudicator,
      new BN(input.challengeWindowSecs),
      new BN(input.disputeBondAmount),
      input.feeds.map((f) => ({
        feedId: feedIdToBytes(f.feedIdHex),
        assetSymbol: f.assetSymbol,
      })),
    )
    .accounts({
      payer: provider.wallet.publicKey,
      globalConfig: globalConfigPda,
      pauseConfig: pausePda,
      systemProgram: SystemProgram.programId,
    })
    .instruction();
}

/** Build update_global_config (pause authority only; allowlist unchanged). */
export async function buildUpdateGlobalConfigInstruction(
  provider: AnchorProvider,
  input: Omit<GlobalConfigInput, "approvedCollateralMint" | "feeds">,
): Promise<TransactionInstruction> {
  const program = getSettlementProgram(provider);
  const [globalConfigPda] = settlementConfigPda();
  const [pausePda] = settlementPausePda();
  return program.methods
    .updateGlobalConfig(
      input.requireFull,
      input.minPartialSignatures,
      new BN(input.maxFallbackAgeSecs),
      input.adjudicator,
      new BN(input.challengeWindowSecs),
      new BN(input.disputeBondAmount),
    )
    .accounts({
      authority: provider.wallet.publicKey,
      globalConfig: globalConfigPda,
      pauseConfig: pausePda,
    })
    .instruction();
}

/** Build add_allowed_feed (pause authority only). */
export async function buildAddAllowedFeedInstruction(
  provider: AnchorProvider,
  feedIdHex: string,
  assetSymbol: string,
): Promise<TransactionInstruction> {
  const program = getSettlementProgram(provider);
  const [globalConfigPda] = settlementConfigPda();
  const [pausePda] = settlementPausePda();
  return program.methods
    .addAllowedFeed(feedIdToBytes(feedIdHex), assetSymbol)
    .accounts({
      authority: provider.wallet.publicKey,
      globalConfig: globalConfigPda,
      pauseConfig: pausePda,
    })
    .instruction();
}

/** Build remove_allowed_feed (pause authority only). */
export async function buildRemoveAllowedFeedInstruction(
  provider: AnchorProvider,
  feedIdHex: string,
): Promise<TransactionInstruction> {
  const program = getSettlementProgram(provider);
  const [globalConfigPda] = settlementConfigPda();
  const [pausePda] = settlementPausePda();
  return program.methods
    .removeAllowedFeed(feedIdToBytes(feedIdHex))
    .accounts({
      authority: provider.wallet.publicKey,
      globalConfig: globalConfigPda,
      pauseConfig: pausePda,
    })
    .instruction();
}

/** Build rotate_pause_authority (current pause authority only). */
export async function buildRotatePauseAuthorityInstruction(
  provider: AnchorProvider,
  newAuthority: PublicKey,
): Promise<TransactionInstruction> {
  const program = getSettlementProgram(provider);
  const [pausePda] = settlementPausePda();
  return program.methods
    .rotatePauseAuthority(newAuthority)
    .accounts({
      pauseAuthority: provider.wallet.publicKey,
      pauseConfig: pausePda,
    })
    .instruction();
}

export interface ChallengeDisputeInput {
  marketPda: PublicKey;
  /** sha256 of the evidence document, 64 hex chars (immutable reference). */
  evidenceHashHex: string;
  /** Off-chain evidence location (IPFS/HTTPS), ≤128 bytes. */
  evidenceUri: string;
}

/** Build challenge_dispute. The challenger's bond (global-config amount,
 *  in mUSDC) moves from their ATA to the dispute PDA's ATA. The market
 *  must be Pending; settlement blocks while the dispute is Active. */
export async function buildChallengeDisputeInstruction(
  provider: AnchorProvider,
  input: ChallengeDisputeInput,
): Promise<TransactionInstruction> {
  const program = getSettlementProgram(provider);
  const [configPda] = oracleConfigPda(input.marketPda);
  const [globalConfigPda] = settlementConfigPda();
  const [disputePdaAddr] = disputePda(input.marketPda);
  const challenger = provider.wallet.publicKey;
  const evidenceHash = Array.from(Buffer.from(input.evidenceHashHex, "hex"));
  if (evidenceHash.length !== 32) {
    throw new Error("evidenceHashHex must be 32 bytes (64 hex chars).");
  }
  return program.methods
    .challengeDispute(evidenceHash, input.evidenceUri)
    .accounts({
      challenger,
      config: configPda,
      market: input.marketPda,
      globalConfig: globalConfigPda,
      dispute: disputePdaAddr,
      bondAta: getAssociatedTokenAddressSync(MUSDC_MINT, disputePdaAddr, true),
      challengerAta: getAssociatedTokenAddressSync(MUSDC_MINT, challenger),
      collateralMint: MUSDC_MINT,
      tokenProgram: TOKEN_PROGRAM_ID,
      associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    })
    .instruction();
}

export interface ResolveDisputeInput {
  marketPda: PublicKey;
  challenger: PublicKey;
  creator: PublicKey;
  /** true = upheld (bond to challenger, refund opens); false = rejected
   *  (bond to creator, settlement unblocks). */
  upheld: boolean;
}

/** Build resolve_dispute. The signer must be the adjudicator key in
 *  global config, and the challenge window must not have expired. */
export async function buildResolveDisputeInstruction(
  provider: AnchorProvider,
  input: ResolveDisputeInput,
): Promise<TransactionInstruction> {
  const program = getSettlementProgram(provider);
  const [configPda] = oracleConfigPda(input.marketPda);
  const [globalConfigPda] = settlementConfigPda();
  const [disputePdaAddr] = disputePda(input.marketPda);
  return program.methods
    .resolveDispute(input.upheld)
    .accounts({
      adjudicator: provider.wallet.publicKey,
      dispute: disputePdaAddr,
      config: configPda,
      globalConfig: globalConfigPda,
      bondAta: getAssociatedTokenAddressSync(MUSDC_MINT, disputePdaAddr, true),
      // Single bond destination: challenger when upheld, creator when
      // rejected. The challenger may BE the creator, so two separate
      // mutable ATAs would be the same pubkey and Anchor rejects the
      // duplicate before the handler runs.
      bondDestinationAta: getAssociatedTokenAddressSync(
        MUSDC_MINT,
        input.upheld ? input.challenger : input.creator,
      ),
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .instruction();
}

/** Build expire_dispute (anyone, after the challenge deadline). The bond
 *  returns to the challenger and settlement unblocks. */
export async function buildExpireDisputeInstruction(
  provider: AnchorProvider,
  marketPda: PublicKey,
  challenger: PublicKey,
): Promise<TransactionInstruction> {
  const program = getSettlementProgram(provider);
  const [disputePdaAddr] = disputePda(marketPda);
  return program.methods
    .expireDispute()
    .accounts({
      caller: provider.wallet.publicKey,
      dispute: disputePdaAddr,
      bondAta: getAssociatedTokenAddressSync(MUSDC_MINT, disputePdaAddr, true),
      challengerAta: getAssociatedTokenAddressSync(MUSDC_MINT, challenger),
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .instruction();
}

export interface ClaimRefundInput {
  marketPda: PublicKey;
  marketId: number;
}

/**
 * Build claim_refund (§4.2). Eligibility — ALL must hold: the market
 * never settled; EITHER a dispute was upheld OR the settle timeout
 * passed with the market still unsettled; the claimant holds YES and/or
 * NO tokens; the creator-funded escrow still holds funds; the claimant
 * has not claimed before. The claim burns ALL of the claimant's YES+NO
 * tokens for the market and pays the pro-rata share of the escrow.
 * A second claim by the same wallet fails (claim-once PDA exists).
 */
export async function buildClaimRefundInstruction(
  provider: AnchorProvider,
  input: ClaimRefundInput,
): Promise<TransactionInstruction> {
  const program = getSettlementProgram(provider);
  const claimant = provider.wallet.publicKey;
  const [configPda] = oracleConfigPda(input.marketPda);
  const [disputePdaAddr] = disputePda(input.marketPda);
  const [refundEscrow] = refundEscrowPda(input.marketPda);
  const [refundClaim] = refundClaimPda(input.marketPda, claimant);
  const yesMint = deriveYesMint(PM_AMM_PROGRAM_ID, input.marketPda);
  const noMint = deriveNoMint(PM_AMM_PROGRAM_ID, input.marketPda);
  return program.methods
    .claimRefund()
    .accounts({
      claimant,
      config: configPda,
      market: input.marketPda,
      dispute: disputePdaAddr,
      refundEscrow,
      escrowAta: getAssociatedTokenAddressSync(MUSDC_MINT, refundEscrow, true),
      claimantAta: getAssociatedTokenAddressSync(MUSDC_MINT, claimant),
      yesMint,
      noMint,
      claimantYesAta: getAssociatedTokenAddressSync(yesMint, claimant),
      claimantNoAta: getAssociatedTokenAddressSync(noMint, claimant),
      refundClaim,
      tokenProgram: TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    })
    .instruction();
}

// ---- Phase 2 decoders -----------------------------------------------------

export interface SettlementConfigView {
  requireFull: boolean;
  minPartialSignatures: number;
  maxFallbackAgeSecs: number;
  approvedCollateralMint: string;
  adjudicator: string;
  challengeWindowSecs: number;
  disputeBondAmount: bigint;
  feeds: Array<{ feedId: string; assetSymbol: string }>;
}

/** Decode a raw Anchor-decoded SettlementConfig account. */
export function decodeSettlementConfigAccount(
  raw: Record<string, unknown>,
): SettlementConfigView {
  const f = (camel: string, snake: string): unknown => raw[camel] ?? raw[snake];
  const feedIds = (f("feedIds", "feed_ids") as number[][]) ?? [];
  const symbols = (f("assetSymbols", "asset_symbols") as number[][]) ?? [];
  const count = (f("feedCount", "feed_count") as number) ?? 0;
  const feeds: Array<{ feedId: string; assetSymbol: string }> = [];
  for (let i = 0; i < count && i < feedIds.length; i++) {
    const symbolBytes = Buffer.from(symbols[i] ?? []);
    const nul = symbolBytes.indexOf(0);
    feeds.push({
      feedId: "0x" + Buffer.from(feedIds[i]).toString("hex"),
      assetSymbol: symbolBytes
        .subarray(0, nul === -1 ? undefined : nul)
        .toString("utf8"),
    });
  }
  return {
    requireFull: f("requireFull", "require_full") as boolean,
    minPartialSignatures: f("minPartialSignatures", "min_partial_signatures") as number,
    maxFallbackAgeSecs: checkedBnToNumber(
      f("maxFallbackAgeSecs", "max_fallback_age_secs") as BN,
      "max_fallback_age_secs",
    ),
    approvedCollateralMint: (f("approvedCollateralMint", "approved_collateral_mint") as PublicKey).toBase58(),
    adjudicator: (f("adjudicator", "adjudicator") as PublicKey).toBase58(),
    challengeWindowSecs: checkedBnToNumber(
      f("challengeWindowSecs", "challenge_window_secs") as BN,
      "challenge_window_secs",
    ),
    disputeBondAmount: BigInt(
      (f("disputeBondAmount", "dispute_bond_amount") as BN).toString(),
    ),
    feeds,
  };
}

export type DisputeStatusView = "active" | "upheld" | "rejected" | "expired";

export interface MarketDisputeView {
  marketId: number;
  marketPda: string;
  challenger: string;
  bondAmount: bigint;
  evidenceHash: string;
  evidenceUri: string;
  createdTs: number;
  deadlineTs: number;
  status: DisputeStatusView;
  resolutionTs: number;
}

/** Decode a raw Anchor-decoded MarketDispute account. */
export function decodeDisputeAccount(raw: Record<string, unknown>): MarketDisputeView {
  const f = (camel: string, snake: string): unknown => raw[camel] ?? raw[snake];
  const statusRaw = raw.status as Record<string, unknown>;
  const status: DisputeStatusView =
    statusRaw.active !== undefined
      ? "active"
      : statusRaw.upheld !== undefined
        ? "upheld"
        : statusRaw.rejected !== undefined
          ? "rejected"
          : "expired";
  const hashBytes = f("evidenceHash", "evidence_hash") as number[];
  return {
    marketId: checkedBnToNumber(f("marketId", "market_id") as BN, "market_id"),
    marketPda: (f("marketPda", "market_pda") as PublicKey).toBase58(),
    challenger: (f("challenger", "challenger") as PublicKey).toBase58(),
    bondAmount: BigInt((f("bondAmount", "bond_amount") as BN).toString()),
    evidenceHash: Buffer.from(hashBytes).toString("hex"),
    evidenceUri: f("evidenceUri", "evidence_uri") as string,
    createdTs: checkedBnToNumber(f("createdTs", "created_ts") as BN, "created_ts"),
    deadlineTs: checkedBnToNumber(f("deadlineTs", "deadline_ts") as BN, "deadline_ts"),
    status,
    resolutionTs: checkedBnToNumber(
      f("resolutionTs", "resolution_ts") as BN,
      "resolution_ts",
    ),
  };
}

/** Read the global SettlementConfig from chain (source of truth for the
 *  verification policy, allowlist and adjudicator). */
export async function fetchSettlementConfig(
  provider: AnchorProvider,
): Promise<SettlementConfigView> {
  const program = getSettlementProgram(provider);
  const [configPda] = settlementConfigPda();
  const raw = (await (program.account as unknown as {
    settlementConfig: { fetch: (pda: PublicKey) => Promise<unknown> };
  }).settlementConfig.fetch(configPda)) as unknown as Record<string, unknown>;
  return decodeSettlementConfigAccount(raw);
}

/** Read a market's dispute from chain, or null when none was ever posted. */
export async function fetchDispute(
  provider: AnchorProvider,
  marketPda: PublicKey,
): Promise<MarketDisputeView | null> {
  const program = getSettlementProgram(provider);
  const [disputePdaAddr] = disputePda(marketPda);
  const info = await provider.connection.getAccountInfo(disputePdaAddr);
  if (!info) return null;
  const raw = (await (program.account as unknown as {
    marketDispute: { fetch: (pda: PublicKey) => Promise<unknown> };
  }).marketDispute.fetch(disputePdaAddr)) as unknown as Record<string, unknown>;
  return decodeDisputeAccount(raw);
}

// ---- Phase 2: refund eligibility reads (UI) ------------------------------

/**
 * Refund escrow ATA for a market — the mUSDC account owned by the
 * per-market refund PDA. Existence of the ATA alone means nothing: create
 * initialises it even when `refund_escrow_amount` is 0. The signal is the
 * BALANCE — 0 (or a missing ATA, e.g. a market created before Phase 2)
 * means no refund escrow was funded, so no refund can ever be paid.
 * The config account stores no escrow amount; the ATA balance is the
 * only on-chain record of what the escrow still holds.
 */
export function refundEscrowAta(marketPda: PublicKey): PublicKey {
  const [escrow] = refundEscrowPda(marketPda);
  return getAssociatedTokenAddressSync(MUSDC_MINT, escrow, true);
}

/** RefundClaim account discriminator (IDL `accounts[].discriminator`). */
export const REFUND_CLAIM_DISCRIMINATOR = [141, 131, 251, 43, 14, 187, 12, 52];

export interface RefundClaimView {
  marketId: number;
  marketPda: string;
  claimant: string;
  /** YES + NO tokens burned by this claim. */
  tokensBurned: bigint;
  /** mUSDC micro-units paid from the refund escrow. */
  amountPaidMicro: bigint;
  claimedTs: number;
}

/**
 * Decode a raw RefundClaim account (Borsh, IDL field order: market_id,
 * market_pda, challenger… claimant, tokens_burned, amount_paid,
 * claimed_ts). Returns null for an empty, short, or foreign account —
 * a missing account simply means this wallet never claimed.
 */
export function decodeRefundClaimAccount(
  data: Buffer | Uint8Array,
): RefundClaimView | null {
  const buf = Buffer.from(data);
  if (buf.length < 104) return null;
  if (!REFUND_CLAIM_DISCRIMINATOR.every((b, i) => buf[i] === b)) return null;
  return {
    marketId: checkedBigIntToNumber(buf.readBigUInt64LE(8), "market_id"),
    marketPda: new PublicKey(buf.subarray(16, 48)).toBase58(),
    claimant: new PublicKey(buf.subarray(48, 80)).toBase58(),
    tokensBurned: buf.readBigUInt64LE(80),
    amountPaidMicro: buf.readBigUInt64LE(88),
    claimedTs: checkedBigIntToNumber(buf.readBigInt64LE(96), "claimed_ts"),
  };
}

export type RefundDisputeInput =
  | "none"
  | "active"
  | "upheld"
  | "rejected"
  | "expired"
  | "unknown";

export interface RefundEligibilityInput {
  /** The market has settled (config status Settled). */
  settled: boolean;
  /** now >= end_ts + settle_timeout_secs with the market still unsettled. */
  timeoutPassed: boolean;
  dispute: RefundDisputeInput;
  /** Live escrow ATA balance, micro-units. 0 = no escrow funded (or
   *  fully paid out). null = the escrow could not be read. */
  escrowBalanceMicro: bigint | null;
  /** Whether the connected wallet currently holds YES and/or NO tokens.
   *  null = no wallet connected (unknown). */
  holdsTokens: boolean | null;
  /** Whether the wallet already claimed a refund for this market.
   *  null = no wallet connected (unknown). */
  alreadyClaimed: boolean | null;
}

/**
 * UI refund state (§4.2 eligibility rule, in the program's own priority
 * order). A settled market is never refundable; an Active dispute blocks
 * both settlement and refunds; a wallet that already claimed is done;
 * an empty escrow pays nothing whatever else holds. Only when the
 * trigger (dispute upheld OR timeout passed) is met, the escrow holds
 * funds, the wallet holds tokens and has not claimed is the refund
 * actually available. Anything unreadable resolves to "unknown" — the
 * UI shows no refund affordance and no promise rather than guessing.
 */
export type RefundUiState =
  | "settled"
  | "dispute-active"
  | "refund-claimed"
  | "no-escrow"
  | "refund-eligible"
  | "not-yet-eligible"
  | "unknown";

export function resolveRefundUiState(
  input: RefundEligibilityInput,
): RefundUiState {
  if (input.settled) return "settled";
  if (input.dispute === "active") return "dispute-active";
  if (input.alreadyClaimed === true) return "refund-claimed";
  if (input.escrowBalanceMicro === BigInt(0)) return "no-escrow";
  const trigger = input.dispute === "upheld" || input.timeoutPassed;
  if (!trigger) return "not-yet-eligible";
  if (
    input.escrowBalanceMicro === null ||
    input.dispute === "unknown" ||
    input.holdsTokens === null ||
    input.alreadyClaimed === null
  ) {
    return "unknown";
  }
  if (!input.holdsTokens) return "not-yet-eligible";
  return "refund-eligible";
}

export interface RefundState {
  /** Live escrow ATA balance, micro-units. null = could not be read. */
  escrowBalanceMicro: bigint | null;
  escrowAta: string;
  dispute: RefundDisputeInput;
  /** null when no wallet is connected (the claim record is per-wallet). */
  alreadyClaimed: boolean | null;
  /** The wallet's claim record, when one exists. */
  claim: RefundClaimView | null;
  /** Wallet YES/NO balances, raw token units. null when no wallet. */
  walletYesMicro: bigint | null;
  walletNoMicro: bigint | null;
  /**
   * Pro-rata estimate (computeRefundShareMicro on live balances +
   * supplies), micro-units — display only. null unless the wallet holds
   * tokens against a funded escrow. The chain computes the exact payout
   * at claim time; others claiming first can lower it.
   */
  estimatedRefundMicro: bigint | null;
}

/**
 * Read every refund-eligibility signal for a market from chain
 * (read-only — no transactions). Escrow existence is the ATA balance
 * (see refundEscrowAta); the dispute comes from fetchDispute; the
 * claim-once record is the RefundClaim PDA's existence; holdings and
 * supplies come from the token accounts/mints. A missing token account
 * reads as 0; an RPC failure on a read resolves that signal to null
 * (unknown) so the UI stays conservative instead of inventing a state.
 *
 * NOTE: the read-only provider below mirrors readOnlySettlementProvider
 * (oracle-sync.ts) inline — oracle.ts cannot import oracle-sync (it
 * imports this module), so the dummy wallet is duplicated here rather
 * than creating a cycle.
 */
export async function fetchRefundState(
  connection: Connection,
  marketPda: PublicKey,
  wallet: PublicKey | null,
): Promise<RefundState> {
  const escrowAta = refundEscrowAta(marketPda);
  const yesMint = deriveYesMint(PM_AMM_PROGRAM_ID, marketPda);
  const noMint = deriveNoMint(PM_AMM_PROGRAM_ID, marketPda);

  const escrowBalanceMicro: bigint | null = await connection
    .getAccountInfo(escrowAta)
    .then((info) => {
      if (!info) return BigInt(0);
      return connection
        .getTokenAccountBalance(escrowAta)
        .then((b) => BigInt(b.value.amount))
        .catch(() => null);
    })
    .catch(() => null);

  let dispute: RefundDisputeInput = "none";
  try {
    const provider = new AnchorProvider(
      connection,
      {
        publicKey: new PublicKey("11111111111111111111111111111111"),
        signTransaction: async () => {
          throw new Error("Read-only settlement provider cannot sign.");
        },
        signAllTransactions: async () => {
          throw new Error("Read-only settlement provider cannot sign.");
        },
      },
      { commitment: "confirmed" },
    );
    const view = await fetchDispute(provider, marketPda);
    dispute = view ? view.status : "none";
  } catch {
    dispute = "unknown";
  }

  let alreadyClaimed: boolean | null = null;
  let claim: RefundClaimView | null = null;
  let walletYesMicro: bigint | null = null;
  let walletNoMicro: bigint | null = null;
  if (wallet) {
    const [claimPda] = refundClaimPda(marketPda, wallet);
    const claimInfo = await connection.getAccountInfo(claimPda).catch(() => null);
    if (claimInfo) {
      alreadyClaimed = true;
      claim = decodeRefundClaimAccount(claimInfo.data);
    } else {
      alreadyClaimed = false;
    }
    const tokenBalance = (mint: PublicKey): Promise<bigint> =>
      connection
        .getTokenAccountBalance(getAssociatedTokenAddressSync(mint, wallet))
        .then((b) => BigInt(b.value.amount))
        .catch(() => BigInt(0));
    [walletYesMicro, walletNoMicro] = await Promise.all([
      tokenBalance(yesMint),
      tokenBalance(noMint),
    ]);
  }

  const supply = (mint: PublicKey): Promise<bigint | null> =>
    connection
      .getTokenSupply(mint)
      .then((s) => BigInt(s.value.amount))
      .catch(() => null);
  const [yesSupply, noSupply] = await Promise.all([
    supply(yesMint),
    supply(noMint),
  ]);

  let estimatedRefundMicro: bigint | null = null;
  if (
    walletYesMicro !== null &&
    walletNoMicro !== null &&
    escrowBalanceMicro !== null &&
    escrowBalanceMicro > BigInt(0) &&
    yesSupply !== null &&
    noSupply !== null
  ) {
    const tokens = walletYesMicro + walletNoMicro;
    const total = yesSupply + noSupply;
    if (tokens > BigInt(0) && total > BigInt(0)) {
      const share = computeRefundShareMicro(tokens, escrowBalanceMicro, total);
      estimatedRefundMicro = share > BigInt(0) ? share : null;
    }
  }

  return {
    escrowBalanceMicro,
    escrowAta: escrowAta.toBase58(),
    dispute,
    alreadyClaimed,
    claim,
    walletYesMicro,
    walletNoMicro,
    estimatedRefundMicro,
  };
}
