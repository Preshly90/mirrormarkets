import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { BN } from "@anchor-lang/core";
import { PublicKey } from "@solana/web3.js";
import bs58 from "bs58";
import { SETTLEMENT_IDL } from "@/lib/predict/oracle-idl";
import {
  PYTH_FEEDS,
  PYTH_RECEIVER_PROGRAM_ID,
  WORMHOLE_PROGRAM_ID,
  computeRefundShareMicro,
  confPct,
  confWithinLimit,
  createOracleMarket,
  decodeDisputeAccount,
  decodeOracleConfigAccount,
  decodeSettlementConfigAccount,
  defaultAllowlistFeeds,
  disputePda,
  feedAccountForFeed,
  feedIdToBytes,
  fetchHermesPriceUpdate,
  fromTarget6dp,
  getGuardianSetPda,
  getReceiverConfigPda,
  getReceiverTreasuryPda,
  getSettlementProgram,
  getSettlementProgramId,
  getVaaGuardianSetIndex,
  isSettlementProgramDeployed,
  marketAuthorityPda,
  normalizePriceTo6dp,
  oracleConfigPda,
  outcomeForPrice,
  outcomeForRawPrice,
  parsePriceUpdateV2,
  refundClaimPda,
  refundEscrowPda,
  resolveOracleConfigInput,
  settlementConfigPda,
  settlementPausePda,
  shortFeedId,
  toTarget6dp,
  trimVaaSignatures,
  validateOracleConfig,
  type OracleMarketConfigInput,
} from "@/lib/predict/oracle";

function validInput(over: Partial<OracleMarketConfigInput> = {}): OracleMarketConfigInput {
  return {
    asset: "SOL",
    operator: "above",
    targetPriceUsd: 100,
    name: "Will SOL close above $100?",
    durationSecs: 3600,
    initialPriceBps: 5000,
    ...over,
  };
}

describe("validateOracleConfig", () => {
  it("accepts a clean config", () => {
    expect(validateOracleConfig(validInput())).toEqual([]);
  });

  it("rejects a non-positive target, a bad duration, and an over-long name", () => {
    expect(validateOracleConfig(validInput({ targetPriceUsd: 0 })).join(" ")).toMatch(
      /positive/,
    );
    expect(validateOracleConfig(validInput({ durationSecs: 300 })).join(" ")).toMatch(
      /300/,
    );
    expect(validateOracleConfig(validInput({ name: "x".repeat(65) })).join(" ")).toMatch(
      /64 bytes/,
    );
  });

  it("rejects non-positive window, staleness, confidence and timeout", () => {
    expect(
      validateOracleConfig(validInput({ observationWindowSecs: 0 })).join(" "),
    ).toMatch(/Observation window/);
    expect(validateOracleConfig(validInput({ maxStalenessSecs: 0 })).join(" ")).toMatch(
      /Max staleness/,
    );
    expect(validateOracleConfig(validInput({ maxConfBps: 0 })).join(" ")).toMatch(
      /Max confidence/,
    );
    expect(validateOracleConfig(validInput({ settleTimeoutSecs: -1 })).join(" ")).toMatch(
      /Settle timeout/,
    );
  });

  it("fills defaults", () => {
    const r = resolveOracleConfigInput(validInput());
    expect(r.observationWindowSecs).toBe(3600);
    expect(r.maxStalenessSecs).toBe(300);
    expect(r.maxConfBps).toBe(200);
    expect(r.settleTimeoutSecs).toBe(604800);
    expect(r.observationPolicy).toBe("at_expiry");
    expect(r.targetPrice6dp).toBe(BigInt(100_000_000));
    expect(r.feed).toBe(PYTH_FEEDS.SOL);
  });
});

describe("target price scaling", () => {
  it("round-trips USD <-> 6dp micro-units", () => {
    expect(toTarget6dp(100.5)).toBe(BigInt(100_500_000));
    expect(fromTarget6dp(BigInt(100_500_000))).toBeCloseTo(100.5);
  });

  it("normalises a Pyth price (-8 expo) to 6dp", () => {
    // $72.31 at expo -8 => raw 7_231_000_000 => 72_310_000 micro-units.
    expect(normalizePriceTo6dp(BigInt(7_231_000_000), -8)).toBe(BigInt(72_310_000));
    expect(normalizePriceTo6dp(BigInt(100_000_000), -6)).toBe(BigInt(100_000_000));
  });

  it("rejects non-positive prices and absurd exponents", () => {
    expect(normalizePriceTo6dp(BigInt(0), -8)).toBeNull();
    expect(normalizePriceTo6dp(-BigInt(5), -8)).toBeNull();
    expect(normalizePriceTo6dp(BigInt(100), -19)).toBeNull();
    expect(normalizePriceTo6dp(BigInt(100), 1)).toBeNull();
  });

  it("truncates toward zero on downscale (market rule, §5.2): sub-cent remainder is dropped, never rounded up", () => {
    // $72.31000099 at expo -8: the 99 sub-cent units are dropped.
    expect(normalizePriceTo6dp(BigInt(7_231_000_099), -8)).toBe(BigInt(72_310_000));
    // $72.31000999: truncates to 72,310,009 micro-units, never rounds to 72,310,010.
    expect(normalizePriceTo6dp(BigInt(7_231_000_999), -8)).toBe(BigInt(72_310_009));
    // Same truncation the Rust checked_div performs, so the outcome
    // comparison on truncated integers is deterministic on both sides.
    expect(
      outcomeForPrice("at_or_above", normalizePriceTo6dp(BigInt(7_231_000_099), -8) as bigint, BigInt(72_310_000)),
    ).toBe("yes");
    expect(
      outcomeForPrice("above", normalizePriceTo6dp(BigInt(7_231_000_099), -8) as bigint, BigInt(72_310_000)),
    ).toBe("no");
  });
});

describe("outcomeForPrice — equality is defined by the operator", () => {
  const target = BigInt(100_000_000);
  it("Above: price == target settles NO; strictly above settles YES", () => {
    expect(outcomeForPrice("above", target, target)).toBe("no");
    expect(outcomeForPrice("above", target + BigInt(1), target)).toBe("yes");
    expect(outcomeForPrice("above", target - BigInt(1), target)).toBe("no");
  });
  it("AtOrAbove: price == target settles YES", () => {
    expect(outcomeForPrice("at_or_above", target, target)).toBe("yes");
    expect(outcomeForPrice("at_or_above", target - BigInt(1), target)).toBe("no");
  });
  it("Below: price == target settles NO; strictly below settles YES", () => {
    expect(outcomeForPrice("below", target, target)).toBe("no");
    expect(outcomeForPrice("below", target - BigInt(1), target)).toBe("yes");
  });
  it("AtOrBelow: price == target settles YES", () => {
    expect(outcomeForPrice("at_or_below", target, target)).toBe("yes");
    expect(outcomeForPrice("at_or_below", target + BigInt(1), target)).toBe("no");
  });
});

describe("confWithinLimit (u128 ratio check)", () => {
  it("accepts conf at exactly the limit, rejects above it", () => {
    // price 100_000_000, max 200 bps = 2% => max conf 2_000_000.
    expect(confWithinLimit(BigInt(2_000_000), BigInt(100_000_000), 200)).toBe(true);
    expect(confWithinLimit(BigInt(2_000_001), BigInt(100_000_000), 200)).toBe(false);
    expect(confWithinLimit(BigInt(0), BigInt(100_000_000), 200)).toBe(true);
    expect(confWithinLimit(BigInt(1), BigInt(0), 200)).toBe(false);
  });
  it("confPct matches the spec's devnet readings", () => {
    expect(confPct(BigInt(50_000), BigInt(100_000_000))).toBeCloseTo(0.05);
  });
});

describe("PDA derivation (contract seeds)", () => {
  const marketPda = new PublicKey("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE");
  // The real program id (keypair / declare_id! / Anchor.toml agree).
  const programId = getSettlementProgramId();

  it("oracleConfigPda uses seeds ['oracle_config', market_pda]", () => {
    const [pda, bump] = oracleConfigPda(marketPda);
    const [expected, expectedBump] = PublicKey.findProgramAddressSync(
      [Buffer.from("oracle_config"), marketPda.toBuffer()],
      programId,
    );
    expect(pda.equals(expected)).toBe(true);
    expect(bump).toBe(expectedBump);
  });

  it("marketAuthorityPda uses seeds ['market_authority', market_id u64 LE]", () => {
    const [pda, bump] = marketAuthorityPda(12345);
    const seed = Buffer.alloc(8);
    seed.writeBigUInt64LE(BigInt(12345));
    const [expected, expectedBump] = PublicKey.findProgramAddressSync(
      [Buffer.from("market_authority"), seed],
      programId,
    );
    expect(pda.equals(expected)).toBe(true);
    expect(bump).toBe(expectedBump);
    // Different market ids give different authorities.
    expect(marketAuthorityPda(12346)[0].equals(pda)).toBe(false);
  });

  it("settlementPausePda uses seeds ['settlement_pause']", () => {
    const [pda, bump] = settlementPausePda();
    const [expected, expectedBump] = PublicKey.findProgramAddressSync(
      [Buffer.from("settlement_pause")],
      programId,
    );
    expect(pda.equals(expected)).toBe(true);
    expect(bump).toBe(expectedBump);
  });
});

describe("Pyth feed derivation (§5.3)", () => {
  it("reproduces the published devnet feed accounts exactly", () => {
    expect(feedAccountForFeed(PYTH_FEEDS.SOL.feedId).toBase58()).toBe(
      "7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE",
    );
    expect(feedAccountForFeed(PYTH_FEEDS.BTC.feedId).toBase58()).toBe(
      "4cSM2e6rvbGQUFiJbqytoVMi5GgghSMr8LwVrT9VPSPo",
    );
    expect(feedAccountForFeed(PYTH_FEEDS.ETH.feedId).toBase58()).toBe(
      "42amVS4KgzR9rA28tkVYqVXjq9Qa8dcZQMbH5EYFX6XC",
    );
  });
  it("shortFeedId shortens, receiver program id is the canonical one", () => {
    expect(shortFeedId(PYTH_FEEDS.SOL.feedId)).toBe("0xef0d8b…80b56d");
    expect(PYTH_RECEIVER_PROGRAM_ID.toBase58()).toBe(
      "rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ",
    );
  });
});

describe("receiver PDA helpers (SDK seeds, reimplemented locally)", () => {
  it("derives config / treasury / guardian-set PDAs from the documented seeds", () => {
    expect(
      getReceiverConfigPda().equals(
        PublicKey.findProgramAddressSync(
          [Buffer.from("config")],
          PYTH_RECEIVER_PROGRAM_ID,
        )[0],
      ),
    ).toBe(true);
    expect(
      getReceiverTreasuryPda(7).equals(
        PublicKey.findProgramAddressSync(
          [Buffer.from("treasury"), Buffer.from([7])],
          PYTH_RECEIVER_PROGRAM_ID,
        )[0],
      ),
    ).toBe(true);
    const idx = Buffer.alloc(4);
    idx.writeUInt32BE(3, 0);
    expect(
      getGuardianSetPda(3).equals(
        PublicKey.findProgramAddressSync(
          [Buffer.from("GuardianSet"), idx],
          WORMHOLE_PROGRAM_ID,
        )[0],
      ),
    ).toBe(true);
  });

  it("reads the guardian-set index at VAA offset 1 and trims signatures to 5", () => {
    // Fake VAA: version(1) + index u32 BE(1) + count(8) + 8x66-byte sigs + body.
    const body = Buffer.from("price-update-body");
    const vaa = Buffer.concat([
      Buffer.from([1]),
      Buffer.from([0, 0, 0, 2]),
      Buffer.from([8]),
      Buffer.alloc(8 * 66, 0xab),
      body,
    ]);
    expect(getVaaGuardianSetIndex(vaa)).toBe(2);
    const trimmed = trimVaaSignatures(vaa);
    expect(trimmed[5]).toBe(5);
    expect(trimmed.length).toBe(vaa.length - 3 * 66);
    expect(trimmed.subarray(6 + 5 * 66)).toEqual(body);
    // Already at/below the limit: returned unchanged.
    expect(trimVaaSignatures(trimmed)).toBe(trimmed);
  });
});

describe("parsePriceUpdateV2 (§5.4 layout)", () => {
  it("parses price/conf/expo/publish_time at the verified offsets", () => {
    const buf = Buffer.alloc(134);
    buf.writeBigInt64LE(BigInt(99_982_350), 73); // USDC $0.99982350
    buf.writeBigUInt64LE(BigInt(12_345), 81);
    buf.writeInt32LE(-8, 89);
    buf.writeBigInt64LE(BigInt(1_765_000_000), 93);
    const parsed = parsePriceUpdateV2(buf);
    expect(parsed).toEqual({
      priceRaw: BigInt(99_982_350),
      confRaw: BigInt(12_345),
      expo: -8,
      publishTime: 1_765_000_000,
    });
  });
  it("returns null for a short account", () => {
    expect(parsePriceUpdateV2(Buffer.alloc(50))).toBeNull();
  });
});

describe("Hermes fetch without an API key", () => {
  it("fails with a clear 'Pyth API key not configured' error, never silently", async () => {
    delete process.env.PYTH_API_KEY;
    await expect(
      fetchHermesPriceUpdate(PYTH_FEEDS.SOL.feedId),
    ).rejects.toThrow(/Pyth API key not configured/);
  });
});

describe("program id + deployment gate", () => {
  it("reports the real program id from the keypair / declare_id! / Anchor.toml", () => {
    expect(getSettlementProgramId().toBase58()).toBe(
      "CiE1Htbx1CobxFiSH5u8NrEEc2mKN47oUgjokkXRo3gM",
    );
    delete process.env.NEXT_PUBLIC_SETTLEMENT_PROGRAM_ID;
    expect(getSettlementProgramId().toBase58()).toBe(
      "CiE1Htbx1CobxFiSH5u8NrEEc2mKN47oUgjokkXRo3gM",
    );
  });

  it("builds a Program from the source-verified IDL without throwing", () => {
    const program = getSettlementProgram({} as never);
    expect(program.programId.toBase58()).toBe(
      "CiE1Htbx1CobxFiSH5u8NrEEc2mKN47oUgjokkXRo3gM",
    );
  });

  it("reports not-deployed when the program account does not exist", async () => {
    const noAccount = { getAccountInfo: async () => null } as never;
    await expect(isSettlementProgramDeployed(noAccount)).resolves.toBe(false);
    const executable = {
      getAccountInfo: async () => ({ executable: true }),
    } as never;
    await expect(isSettlementProgramDeployed(executable)).resolves.toBe(true);
    const nonExecutable = {
      getAccountInfo: async () => ({ executable: false }),
    } as never;
    await expect(isSettlementProgramDeployed(nonExecutable)).resolves.toBe(false);
  });

  it("IDL discriminators equal sha256('global:<name>') / sha256('account:<Name>') [..8]", () => {
    const disc = (s: string) =>
      Array.from(createHash("sha256").update(s).digest().subarray(0, 8));
    for (const ix of SETTLEMENT_IDL.instructions ?? []) {
      const snake = ix.name
        .replace(/([A-Z])/g, "_$1")
        .toLowerCase()
        .replace(/^_/, "");
      expect(ix.discriminator).toEqual(disc(`global:${snake}`));
    }
    for (const acc of SETTLEMENT_IDL.accounts ?? []) {
      expect(acc.discriminator).toEqual(disc(`account:${acc.name}`));
    }
  });

  it("createOracleMarket rejects an invalid config before touching the program", async () => {
    await expect(
      createOracleMarket({} as never, validInput({ targetPriceUsd: -1 })),
    ).rejects.toThrow(/Invalid oracle market config/);
  });

  it("validation mirrors the program bounds (conf 1..10000 bps, timeout <= 1y)", () => {
    expect(validateOracleConfig(validInput({ maxConfBps: 10_001 })).join(" ")).toMatch(
      /10,000/,
    );
    expect(validateOracleConfig(validInput({ maxConfBps: 0 })).join(" ")).toMatch(
      /10,000/,
    );
    expect(
      validateOracleConfig(validInput({ settleTimeoutSecs: 365 * 24 * 3600 + 1 })).join(" "),
    ).toMatch(/1 year/);
  });
});

describe("decodeOracleConfigAccount", () => {
  it("decodes a settled config, including base58 settle signature", () => {
    const feedBytes = Array.from(
      Buffer.from(PYTH_FEEDS.SOL.feedId.replace(/^0x/, ""), "hex"),
    );
    const sigBytes = Array.from({ length: 64 }, (_, i) => i);
    // Fixture keys are snake_case (the IDL's field names); the live Anchor
    // coder returns camelCase — the decoder accepts both (see the camelCase
    // test below). Enum variant keys stay camelCase either way.
    const raw = {
      market_id: new BN(42),
      market_pda: new PublicKey("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE"),
      pyth_feed_id: feedBytes,
      oracle_program_id: PYTH_RECEIVER_PROGRAM_ID,
      asset_symbol: "SOL",
      operator: { atOrAbove: {} },
      target_price: new BN("100000000"),
      target_expo: -6,
      expiry_ts: new BN(1_765_000_000),
      observation_policy: { atExpiry: {} },
      observation_window_secs: new BN(3600),
      max_staleness_secs: new BN(300),
      max_conf_bps: 200,
      settle_timeout_secs: new BN(604800),
      status: { settled: {} },
      final_price: new BN("7231000000"),
      final_expo: -8,
      final_publish_time: new BN(1_765_000_100),
      final_outcome: { yes: {} },
      settle_signature: sigBytes,
      settle_slot: new BN(123456),
      fallback: false,
      creator_wallet: new PublicKey("11111111111111111111111111111111"),
    };
    const config = decodeOracleConfigAccount(raw as unknown as Record<string, unknown>);
    expect(config.marketId).toBe(42);
    expect(config.pythFeedId).toBe(PYTH_FEEDS.SOL.feedId);
    expect(config.operator).toBe("at_or_above");
    expect(config.status).toBe("settled");
    expect(config.finalOutcome).toBe("yes");
    expect(config.targetPrice6dp).toBe(BigInt(100_000_000));
    expect(config.settleSlot).toBe(123456);
    // Signature round-trips through base58 to the original 64 bytes.
    expect(config.settleSignature).toMatch(/^[1-9A-HJ-NP-Za-km-z]+$/);
    expect(Buffer.from(bs58.decode(config.settleSignature as string))).toEqual(
      Buffer.from(sigBytes),
    );
  });

  it("decodes camelCase keys, the shape the live Anchor coder returns", () => {
    const feedBytes = Array.from(
      Buffer.from(PYTH_FEEDS.SOL.feedId.replace(/^0x/, ""), "hex"),
    );
    // Live fetch 2026-12-02 returns camelCase keys (marketId, pythFeedId,
    // ...); the decoder must accept them, not only snake_case fixtures.
    const raw = {
      marketId: new BN(44),
      marketPda: new PublicKey("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE"),
      pythFeedId: feedBytes,
      oracleProgramId: PYTH_RECEIVER_PROGRAM_ID,
      assetSymbol: "SOL",
      operator: { above: {} },
      targetPrice: new BN("69050000"),
      targetExpo: -6,
      expiryTs: new BN(1_765_000_000),
      observationPolicy: { atExpiry: {} },
      observationWindowSecs: new BN(3600),
      maxStalenessSecs: new BN(300),
      maxConfBps: 200,
      settleTimeoutSecs: new BN(604800),
      status: { pending: {} },
      finalPrice: new BN(0),
      finalExpo: 0,
      finalPublishTime: new BN(0),
      finalOutcome: null,
      settleSignature: Array(64).fill(0),
      settleSlot: new BN(0),
      fallback: false,
      creatorWallet: new PublicKey("11111111111111111111111111111111"),
    };
    const config = decodeOracleConfigAccount(raw as unknown as Record<string, unknown>);
    expect(config.marketId).toBe(44);
    expect(config.pythFeedId).toBe(PYTH_FEEDS.SOL.feedId);
    expect(config.operator).toBe("above");
    expect(config.status).toBe("pending");
    expect(config.targetPrice6dp).toBe(BigInt(69_050_000));
    expect(config.expiryTs).toBe(1_765_000_000);
    expect(config.finalOutcome).toBeNull();
  });

  it("maps a pending config's zeroed settlement fields to null", () => {
    const feedBytes = Array.from(
      Buffer.from(PYTH_FEEDS.SOL.feedId.replace(/^0x/, ""), "hex"),
    );
    const raw = {
      market_id: new BN(43),
      market_pda: new PublicKey("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE"),
      pyth_feed_id: feedBytes,
      oracle_program_id: PYTH_RECEIVER_PROGRAM_ID,
      asset_symbol: "SOL",
      operator: { above: {} },
      target_price: new BN("100000000"),
      target_expo: -6,
      expiry_ts: new BN(1_765_000_000),
      observation_policy: { atExpiry: {} },
      observation_window_secs: new BN(3600),
      max_staleness_secs: new BN(300),
      max_conf_bps: 200,
      settle_timeout_secs: new BN(604800),
      status: { pending: {} },
      final_price: new BN(0),
      final_expo: 0,
      final_publish_time: new BN(0),
      final_outcome: null,
      settle_signature: Array(64).fill(0),
      settle_slot: new BN(0),
      fallback: false,
      creator_wallet: new PublicKey("11111111111111111111111111111111"),
    };
    const config = decodeOracleConfigAccount(raw as unknown as Record<string, unknown>);
    expect(config.status).toBe("pending");
    expect(config.finalPriceRaw).toBeNull();
    expect(config.finalExpo).toBeNull();
    expect(config.finalPublishTime).toBeNull();
    expect(config.finalOutcome).toBeNull();
    // All-zero signature (the program cannot know its own tx signature)
    // maps to null — never a fake signature.
    expect(config.settleSignature).toBeNull();
    expect(config.settleSlot).toBeNull();
  });

  it("throws loudly (§5.2) instead of silently rounding an id past 2^53", () => {
    const feedBytes = Array.from(
      Buffer.from(PYTH_FEEDS.SOL.feedId.replace(/^0x/, ""), "hex"),
    );
    const raw = {
      market_id: new BN((BigInt(2) ** BigInt(53) + BigInt(1)).toString()),
      market_pda: new PublicKey("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE"),
      pyth_feed_id: feedBytes,
      oracle_program_id: PYTH_RECEIVER_PROGRAM_ID,
      asset_symbol: "SOL",
      operator: { above: {} },
      target_price: new BN("100000000"),
      target_expo: -6,
      expiry_ts: new BN(1_765_000_000),
      observation_policy: { atExpiry: {} },
      observation_window_secs: new BN(3600),
      max_staleness_secs: new BN(300),
      max_conf_bps: 200,
      settle_timeout_secs: new BN(604800),
      status: { pending: {} },
      final_price: new BN(0),
      final_expo: 0,
      final_publish_time: new BN(0),
      final_outcome: null,
      settle_signature: Array(64).fill(0),
      settle_slot: new BN(0),
      fallback: false,
      creator_wallet: new PublicKey("11111111111111111111111111111111"),
    };
    expect(() =>
      decodeOracleConfigAccount(raw as unknown as Record<string, unknown>),
    ).toThrow(RangeError);
  });
});

describe("Phase 2 — exact price comparison (§5.2, no truncation)", () => {
  it("a price a fraction above the target is Above (truncation would flip it)", () => {
    // $72.31000001 at expo -8 vs $72.31 target at expo -6.
    expect(
      outcomeForRawPrice("above", BigInt("7231000001"), -8, BigInt(72_310_000)),
    ).toBe("yes");
    expect(
      outcomeForRawPrice("above", BigInt("7231000000"), -8, BigInt(72_310_000)),
    ).toBe("no");
    expect(
      outcomeForRawPrice("at_or_above", BigInt("7231000000"), -8, BigInt(72_310_000)),
    ).toBe("yes");
    // The truncating path would have called the first case equal:
    expect(normalizePriceTo6dp(BigInt("7231000001"), -8)).toBe(BigInt(72_310_000));
  });

  it("upscaling direction and Below agree with outcomeForPrice", () => {
    expect(
      outcomeForRawPrice("below", BigInt("7230999999"), -8, BigInt(72_310_000)),
    ).toBe("yes");
    expect(
      outcomeForRawPrice("at_or_below", BigInt("7231000000"), -8, BigInt(72_310_000)),
    ).toBe("yes");
  });
});

describe("Phase 2 — refund share math (§4.2)", () => {
  it("pro-rata, rounded down, capped at the escrow balance", () => {
    expect(computeRefundShareMicro(BigInt(10), BigInt(10_000_000), BigInt(100))).toBe(
      BigInt(1_000_000),
    );
    // Paired holder (20 tokens) gets double the one-sided (10) share.
    expect(computeRefundShareMicro(BigInt(20), BigInt(10_000_000), BigInt(100))).toBe(
      BigInt(2_000_000),
    );
    // Insufficient escrow caps the payout at what remains.
    expect(computeRefundShareMicro(BigInt(100), BigInt(1_000_000), BigInt(100))).toBe(
      BigInt(1_000_000),
    );
    expect(computeRefundShareMicro(BigInt(10), BigInt(0), BigInt(100))).toBe(BigInt(0));
    expect(computeRefundShareMicro(BigInt(0), BigInt(10_000_000), BigInt(100))).toBe(
      BigInt(0),
    );
    expect(computeRefundShareMicro(BigInt(10), BigInt(10_000_000), BigInt(0))).toBe(
      BigInt(0),
    );
  });
});

describe("Phase 2 — creation bounds (§5.2) and escrow validation", () => {
  it("rejects an observation window above the 7-day maximum", () => {
    expect(
      validateOracleConfig(validInput({ observationWindowSecs: 604801 })).join(" "),
    ).toMatch(/Observation window/);
    expect(validateOracleConfig(validInput({ observationWindowSecs: 604800 }))).toEqual(
      [],
    );
  });

  it("rejects max staleness above the 1-day maximum", () => {
    expect(validateOracleConfig(validInput({ maxStalenessSecs: 86401 })).join(" ")).toMatch(
      /Max staleness/,
    );
    expect(validateOracleConfig(validInput({ maxStalenessSecs: 86400 }))).toEqual([]);
  });

  it("rejects a negative refund escrow amount; 0 is valid (no escrow)", () => {
    expect(
      validateOracleConfig(validInput({ refundEscrowAmountMicro: -1 })).join(" "),
    ).toMatch(/Refund escrow/);
    expect(validateOracleConfig(validInput({ refundEscrowAmountMicro: 0 }))).toEqual([]);
    expect(
      resolveOracleConfigInput(validInput({ refundEscrowAmountMicro: 10_000_000 }))
        .refundEscrowAmountMicro,
    ).toBe(10_000_000);
  });
});

describe("Phase 2 — new PDA derivations", () => {
  const marketPda = new PublicKey("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE");
  const claimant = new PublicKey("11111111111111111111111111111111");
  const programId = getSettlementProgramId();

  it("settlementConfigPda uses seeds ['settlement_config']", () => {
    const [pda, bump] = settlementConfigPda();
    const [expected, expectedBump] = PublicKey.findProgramAddressSync(
      [Buffer.from("settlement_config")],
      programId,
    );
    expect(pda.equals(expected)).toBe(true);
    expect(bump).toBe(expectedBump);
  });

  it("disputePda uses seeds ['dispute', market_pda]", () => {
    const [pda] = disputePda(marketPda);
    const [expected] = PublicKey.findProgramAddressSync(
      [Buffer.from("dispute"), marketPda.toBuffer()],
      programId,
    );
    expect(pda.equals(expected)).toBe(true);
  });

  it("refundEscrowPda / refundClaimPda use their documented seeds", () => {
    const [escrow] = refundEscrowPda(marketPda);
    const [expectedEscrow] = PublicKey.findProgramAddressSync(
      [Buffer.from("refund_escrow"), marketPda.toBuffer()],
      programId,
    );
    expect(escrow.equals(expectedEscrow)).toBe(true);
    const [claim] = refundClaimPda(marketPda, claimant);
    const [expectedClaim] = PublicKey.findProgramAddressSync(
      [Buffer.from("refund_claim"), marketPda.toBuffer(), claimant.toBuffer()],
      programId,
    );
    expect(claim.equals(expectedClaim)).toBe(true);
    // Different claimants get different claim PDAs.
    expect(
      refundClaimPda(
        marketPda,
        new PublicKey("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE"),
      )[0].equals(claim),
    ).toBe(false);
  });
});

describe("Phase 2 — decoders (global config + dispute)", () => {
  it("decodeSettlementConfigAccount maps the allowlist and policy", () => {
    const solFeed = Array.from(Buffer.from(PYTH_FEEDS.SOL.feedId.replace(/^0x/, ""), "hex"));
    const feedIds = [solFeed, Array(32).fill(0)];
    const symbols = [Array.from(Buffer.from("SOL\0\0\0\0\0\0\0\0\0\0\0\0\0")), Array(16).fill(0)];
    const raw = {
      require_full: false,
      min_partial_signatures: 5,
      max_fallback_age_secs: new BN(86400),
      approved_collateral_mint: new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ"),
      adjudicator: new PublicKey("FqbhAP1wSPRRtCpwrHYqcfGTkYdwUTt7kb2xytTNeGcZ"),
      challenge_window_secs: new BN(604800),
      dispute_bond_amount: new BN(5_000_000),
      feed_count: 1,
      feed_ids: feedIds,
      asset_symbols: symbols,
    };
    const cfg = decodeSettlementConfigAccount(raw as unknown as Record<string, unknown>);
    expect(cfg.requireFull).toBe(false);
    expect(cfg.minPartialSignatures).toBe(5);
    expect(cfg.feeds).toEqual([{ feedId: PYTH_FEEDS.SOL.feedId, assetSymbol: "SOL" }]);
    expect(cfg.disputeBondAmount).toBe(BigInt(5_000_000));
  });

  it("decodeDisputeAccount maps status variants and evidence", () => {
    const raw = {
      market_id: new BN(1001),
      market_pda: new PublicKey("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE"),
      challenger: new PublicKey("11111111111111111111111111111111"),
      bond_amount: new BN(5_000_000),
      evidence_hash: Array.from(createHash("sha256").update("evidence").digest()),
      evidence_uri: "ipfs://QmTest",
      created_ts: new BN(1_765_000_000),
      deadline_ts: new BN(1_765_604_800),
      status: { active: {} },
      resolution_ts: new BN(0),
    };
    const d = decodeDisputeAccount(raw as unknown as Record<string, unknown>);
    expect(d.status).toBe("active");
    expect(d.evidenceUri).toBe("ipfs://QmTest");
    expect(d.evidenceHash).toBe(createHash("sha256").update("evidence").digest("hex"));
  });

  it("defaultAllowlistFeeds covers SOL/BTC/ETH with canonical symbols", () => {
    const feeds = defaultAllowlistFeeds();
    expect(feeds.map((f) => f.assetSymbol).sort()).toEqual(["BTC", "ETH", "SOL"]);
    expect(feeds.find((f) => f.assetSymbol === "SOL")?.feedId).toEqual(
      feedIdToBytes(PYTH_FEEDS.SOL.feedId),
    );
  });
});
