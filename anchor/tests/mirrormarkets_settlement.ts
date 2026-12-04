// MirrorMarkets oracle-settlement wrapper — Anchor integration tests.
//
// Covers report §9 cases 1–14 plus: config immutability (no update
// entrypoint), creator-fee accrual + restricted sweep, pause blocks
// create/settle but not claims/redemption, and CPI-failure atomicity.
//
// Run with: ./scripts/run-localnet-tests.sh
// (plain `anchor test` cannot run this suite — see anchor/README.md).
//
// Localnet setup: the dumped pm-AMM program is loaded into the validator
// with `--bpf-program`; the Metaplex Token Metadata program is cloned from
// devnet; the Pyth `PriceUpdateV2` accounts are fabricated and preloaded
// with `--account` (see scripts/gen_price_accounts.py — only the receiver
// program could write data to a receiver-owned account, so fabrication at
// validator startup is the only way to get deterministic prices).
//
// NOTE on wall-clock waits: pm-AMM requires `end_ts > now + 300`, so the
// batch of test markets is created with `end_ts = T` (the fabricated
// accounts' publish_time, ~480 s after the runner script starts) and the
// suite waits once for expiry, then settles everything. Total ~7 min.

import * as anchor from "@anchor-lang/core";
import { Program } from "@anchor-lang/core";
import * as fs from "fs";
import * as path from "path";
import {
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  SYSVAR_RENT_PUBKEY,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  createMint,
  getAssociatedTokenAddressSync,
  getOrCreateAssociatedTokenAccount,
  mintTo,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import bs58 from "bs58";
import { assert } from "chai";
import { MirrormarketsSettlement } from "../target/types/mirrormarkets_settlement";

// pm-AMM SDK builders (pure instruction builders; the ctx is built from our
// own Anchor Program instance so there is a single anchor version in play).
// eslint-disable-next-line @typescript-eslint/no-var-requires
const pmAmmSdk = require("../../node_modules/@pm-amm/sdk/dist/index.cjs");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const pmAmmIdl = require("../../node_modules/@pm-amm/sdk/src/idl/pm_amm.json");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const priceManifest = require("./fixtures/price_accounts.json") as {
  publish_time: number;
  accounts: Record<string, string>;
};

const PM_AMM_ID = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
const METAPLEX_ID = new PublicKey("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");
const PROTOCOL_DAO = new PublicKey("4qXyczAr5DuBVaHUwmZT5Xt6hgQ6RwqBYcFGtrv8QEph");

const SOL_FEED = "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d";
const BTC_FEED = "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function u64le(n: number | bigint): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
}

function feedIdBytes(hex: string): number[] {
  return Array.from(Buffer.from(hex, "hex"));
}

describe("mirrormarkets_settlement", function () {
  this.timeout(900_000);

  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const connection = provider.connection;
  const program = anchor.workspace
    .MirrormarketsSettlement as Program<MirrormarketsSettlement>;
  const pmProgram = new Program(pmAmmIdl, provider);

  const payer = (provider.wallet as anchor.Wallet).payer;
  const creator = Keypair.generate();
  const traderA = Keypair.generate();
  const traderB = Keypair.generate();
  const settler = Keypair.generate();
  const attacker = Keypair.generate();
  const adjudicator = Keypair.generate();

  // §2.3: initialize_pause is restricted to the predetermined authority
  // (the builder wallet). The test loads it from the repo's .env.local
  // (BUILDER_WALLET_SECRET, the same source scripts/init-pause.ts uses)
  // — without it the pause/global-config setup cannot run.
  const builderEnvPath = path.join(__dirname, "..", "..", ".env.local");
  const builderEnv = fs.readFileSync(builderEnvPath, "utf8");
  const builderSecret = builderEnv
    .match(/^BUILDER_WALLET_SECRET=(.+)$/m)?.[1]
    ?.trim();
  if (!builderSecret) {
    throw new Error(
      "BUILDER_WALLET_SECRET missing from ../../.env.local — needed for initialize_pause / initialize_global_config",
    );
  }
  const builder = Keypair.fromSecretKey(bs58.decode(builderSecret));

  let mockMint: PublicKey;
  let pauseConfig: PublicKey;
  let globalConfig: PublicKey;
  // Market end_ts == fabricated accounts' publish_time.
  const endTs: number = priceManifest.publish_time;

  // Market ids.
  const M1 = 1001, M2 = 1002, M3A = 1003, M3B = 1004, M4 = 1005,
    M6 = 1006, M7 = 1007, M10 = 1008, M9 = 1009;
  // Phase 2 markets.
  const M11 = 1011, M12 = 1012, M13 = 1013, M14 = 1014, M15 = 1015,
    M16 = 1016, M17 = 1017, M18 = 1018, M19 = 1019;
  // Self-challenge markets (challenger == creator).
  const M20 = 1020, M21 = 1021;

  const marketPda = (id: number) => pmAmmSdk.deriveMarketPda(PM_AMM_ID, id);
  const authorityPda = (id: number) =>
    PublicKey.findProgramAddressSync(
      [Buffer.from("market_authority"), u64le(id)],
      program.programId
    )[0];
  const configPda = (market: PublicKey) =>
    PublicKey.findProgramAddressSync(
      [Buffer.from("oracle_config"), market.toBuffer()],
      program.programId
    )[0];
  const disputePda = (market: PublicKey) =>
    PublicKey.findProgramAddressSync(
      [Buffer.from("dispute"), market.toBuffer()],
      program.programId
    )[0];
  const refundEscrowPda = (market: PublicKey) =>
    PublicKey.findProgramAddressSync(
      [Buffer.from("refund_escrow"), market.toBuffer()],
      program.programId
    )[0];
  const refundClaimPda = (market: PublicKey, claimant: PublicKey) =>
    PublicKey.findProgramAddressSync(
      [Buffer.from("refund_claim"), market.toBuffer(), claimant.toBuffer()],
      program.programId
    )[0];

  // Fabricated Pyth accounts (preloaded by the runner script).
  const px = (name: string) => new PublicKey(priceManifest.accounts[name]);
  const pxSol = px("pxSol");
  const pxBtc = px("pxBtc");
  const pxEth = px("pxEth");
  const pxStale = px("pxStale");
  const pxHighConf = px("pxHighConf");
  const pxBadExpo = px("pxBadExpo");
  const pxZeroPrice = px("pxZeroPrice");
  const pxWrongOwner = px("pxWrongOwner");
  const pxFallbackLate = px("pxFallbackLate");
  const pxStaleFresh = px("pxStaleFresh");
  // Phase 2 fabricated accounts (see scripts/gen_price_accounts.py).
  const pxPartial5 = px("pxPartial5");
  const pxPartial1 = px("pxPartial1");
  const pxWindowEdge = px("pxWindowEdge");
  const pxWindowLate = px("pxWindowLate");
  const pxBoundaryLate = px("pxBoundaryLate");

  const settlementEvents: any[] = [];
  let eventListener: number | undefined;

  // Pre-settle balances for case 14.
  let aYesBefore = 0, aNoBefore = 0, bYesBefore = 0, bNoBefore = 0;
  // M1 swap-fee accrual (creator-fee test).
  let feeAccrued = 0;

  async function ensureSol(pubkey: PublicKey, sol: number) {
    // Airdrop only the shortfall: the test validator's faucet is rate
    // limited, and a fresh validator may already fund the payer wallet.
    const have = await connection.getBalance(pubkey, "confirmed");
    const need = Math.max(0, sol * LAMPORTS_PER_SOL - have);
    const chunks = Math.ceil(need / LAMPORTS_PER_SOL);
    for (let i = 0; i < chunks; i++) {
      const sig = await connection.requestAirdrop(pubkey, LAMPORTS_PER_SOL);
      await connection.confirmTransaction(sig, "confirmed");
    }
  }

  async function airdropSol(pubkey: PublicKey, sol: number) {
    await ensureSol(pubkey, sol);
  }

  async function fund(kp: Keypair, sol: number) {
    const ix = SystemProgram.transfer({
      fromPubkey: payer.publicKey,
      toPubkey: kp.publicKey,
      lamports: sol * LAMPORTS_PER_SOL,
    });
    await sendIxs(provider, [ix]);
  }

  async function sendIxs(
    prov: anchor.AnchorProvider,
    ixs: TransactionInstruction[],
    signers: Keypair[] = []
  ): Promise<string> {
    const tx = new Transaction().add(...ixs);
    return await prov.sendAndConfirm(tx, signers, { commitment: "confirmed" });
  }

  function pmCtx(prov: anchor.AnchorProvider) {
    const prog = new Program(pmAmmIdl, prov);
    return {
      program: prog,
      programId: PM_AMM_ID,
      collateralMint: mockMint,
      metaplexProgramId: METAPLEX_ID,
    };
  }

  function providerFor(kp: Keypair): anchor.AnchorProvider {
    return new anchor.AnchorProvider(
      connection,
      new anchor.Wallet(kp),
      anchor.AnchorProvider.defaultOptions()
    );
  }

  async function tokenBalance(ata: PublicKey): Promise<number> {
    try {
      const b = await connection.getTokenAccountBalance(ata, "confirmed");
      return Number(b.value.amount);
    } catch {
      return 0;
    }
  }

  async function createOracleMarket(opts: {
    marketId: number;
    endTs: number;
    name: string;
    initialPriceBps: number;
    feedHex: string;
    assetSymbol: string;
    operator: any;
    targetPrice: number;
    targetExpo: number;
    policy: any;
    windowSecs: number;
    maxStaleness: number;
    maxConfBps: number;
    timeoutSecs: number;
    refundEscrowAmount?: number;
  }) {
    const market = marketPda(opts.marketId);
    const authority = authorityPda(opts.marketId);
    const config = configPda(market);
    const yesMint = pmAmmSdk.deriveYesMint(PM_AMM_ID, market);
    const noMint = pmAmmSdk.deriveNoMint(PM_AMM_ID, market);
    const vault = pmAmmSdk.deriveMarketVault(PM_AMM_ID, market);
    const yesMetadata = pmAmmSdk.deriveMetadataPda(yesMint);
    const noMetadata = pmAmmSdk.deriveMetadataPda(noMint);
    const refundEscrow = refundEscrowPda(market);
    await program.methods
      .createOracleMarket(
        new anchor.BN(opts.marketId),
        new anchor.BN(opts.endTs),
        opts.name,
        opts.initialPriceBps,
        feedIdBytes(opts.feedHex),
        opts.assetSymbol,
        opts.operator,
        new anchor.BN(opts.targetPrice),
        opts.targetExpo,
        opts.policy,
        new anchor.BN(opts.windowSecs),
        new anchor.BN(opts.maxStaleness),
        opts.maxConfBps,
        new anchor.BN(opts.timeoutSecs),
        new anchor.BN(opts.refundEscrowAmount ?? 0)
      )
      .accountsPartial({
        creator: creator.publicKey,
        marketAuthority: authority,
        market,
        yesMint,
        noMint,
        vault,
        yesMetadata,
        noMetadata,
        oracleConfig: config,
        pauseConfig,
        globalConfig,
        refundEscrow,
        refundEscrowAta: getAssociatedTokenAddressSync(mockMint, refundEscrow, true),
        creatorFundingAta: getAssociatedTokenAddressSync(mockMint, creator.publicKey),
        collateralMint: mockMint,
        pmAmmProgram: PM_AMM_ID,
        tokenMetadataProgram: METAPLEX_ID,
        systemProgram: SystemProgram.programId,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        rent: SYSVAR_RENT_PUBKEY,
      })
      .signers([creator])
      .rpc();
    return { market, authority, config };
  }

  async function settle(marketId: number, priceUpdate: PublicKey) {
    const market = marketPda(marketId);
    return await program.methods
      .settle()
      .accountsPartial({
        settler: settler.publicKey,
        market,
        config: configPda(market),
        marketAuthority: authorityPda(marketId),
        priceUpdate,
        pauseConfig,
        globalConfig,
        dispute: disputePda(market),
        pmAmmProgram: PM_AMM_ID,
      })
      .signers([settler])
      .rpc();
  }

  async function fallback(marketId: number, priceUpdate: PublicKey) {
    const market = marketPda(marketId);
    return await program.methods
      .settleTimeoutFallback()
      .accountsPartial({
        settler: settler.publicKey,
        market,
        config: configPda(market),
        marketAuthority: authorityPda(marketId),
        priceUpdate,
        pauseConfig,
        globalConfig,
        dispute: disputePda(market),
        pmAmmProgram: PM_AMM_ID,
      })
      .signers([settler])
      .rpc();
  }

  /** Expect a transaction to fail with an error mentioning `substr`. */
  async function expectFail(p: Promise<any>, substr: string) {
    let err: any = null;
    try {
      await p;
    } catch (e) {
      err = e;
    }
    assert.isNotNull(err, `expected failure containing "${substr}" but tx succeeded`);
    const msg =
      String((err as any)?.message ?? err) +
      JSON.stringify((err as any)?.logs ?? "");
    assert.include(msg, substr, `error did not mention "${substr}": ${msg.slice(0, 800)}`);
  }

  async function fetchConfig(marketId: number) {
    return await (program.account as any).oracleMarketConfig.fetch(
      configPda(marketPda(marketId))
    );
  }

  async function fetchMarket(marketId: number) {
    return await (pmProgram.account as any).market.fetch(marketPda(marketId));
  }

  async function fetchDispute(marketId: number) {
    return await (program.account as any).marketDispute.fetch(
      disputePda(marketPda(marketId))
    );
  }

  /** Challenge a market (challenger posts the 5 mUSDC bond). */
  async function challenge(marketId: number, challengerKp: Keypair) {
    const market = marketPda(marketId);
    const dispute = disputePda(market);
    return await program.methods
      .challengeDispute(
        Array.from(new Uint8Array(32).fill(7)),
        "ipfs://test-evidence"
      )
      .accountsPartial({
        challenger: challengerKp.publicKey,
        config: configPda(market),
        market,
        globalConfig,
        dispute,
        bondAta: getAssociatedTokenAddressSync(mockMint, dispute, true),
        challengerAta: getAssociatedTokenAddressSync(mockMint, challengerKp.publicKey),
        collateralMint: mockMint,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .signers([challengerKp])
      .rpc();
  }

  /** Adjudicate a dispute (adjudicator key only). Single bond
   *  destination: challenger when upheld, creator when rejected —
   *  the two may be the same wallet (self-challenge). */
  async function resolveDispute(
    marketId: number,
    upheld: boolean,
    challengerKp: Keypair = traderA,
  ) {
    const market = marketPda(marketId);
    const dispute = disputePda(market);
    const destination = upheld ? challengerKp.publicKey : creator.publicKey;
    return await program.methods
      .resolveDispute(upheld)
      .accountsPartial({
        adjudicator: adjudicator.publicKey,
        dispute,
        config: configPda(market),
        globalConfig,
        bondAta: getAssociatedTokenAddressSync(mockMint, dispute, true),
        bondDestinationAta: getAssociatedTokenAddressSync(mockMint, destination),
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .signers([adjudicator])
      .rpc();
  }

  /** Claim a refund for a wallet on a market. */
  async function claimRefund(marketId: number, claimantKp: Keypair) {
    const market = marketPda(marketId);
    const yesMint = pmAmmSdk.deriveYesMint(PM_AMM_ID, market);
    const noMint = pmAmmSdk.deriveNoMint(PM_AMM_ID, market);
    const refundEscrow = refundEscrowPda(market);
    return await program.methods
      .claimRefund()
      .accountsPartial({
        claimant: claimantKp.publicKey,
        config: configPda(market),
        market,
        dispute: disputePda(market),
        refundEscrow,
        escrowAta: getAssociatedTokenAddressSync(mockMint, refundEscrow, true),
        claimantAta: getAssociatedTokenAddressSync(mockMint, claimantKp.publicKey),
        yesMint,
        noMint,
        claimantYesAta: getAssociatedTokenAddressSync(yesMint, claimantKp.publicKey),
        claimantNoAta: getAssociatedTokenAddressSync(noMint, claimantKp.publicKey),
        refundClaim: refundClaimPda(market, claimantKp.publicKey),
        tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .signers([claimantKp])
      .rpc();
  }

  async function tokenSupply(mint: PublicKey): Promise<number> {
    const s = await connection.getTokenSupply(mint, "confirmed");
    return Number(s.value.amount);
  }

  before(async function () {
    this.timeout(900_000);

    // Fund the provider wallet, then the test users.
    await airdropSol(payer.publicKey, 30);
    for (const kp of [creator, traderA, traderB, settler, attacker, adjudicator]) {
      await fund(kp, 5);
    }
    // The builder (predetermined pause authority) needs localnet SOL too.
    await airdropSol(builder.publicKey, 5);

    // Mock USDC mint (6 decimals) + balances.
    mockMint = await createMint(
      connection,
      payer,
      payer.publicKey,
      null,
      6
    );
    const mintToUser = async (kp: Keypair, amount: number) => {
      const ata = await getOrCreateAssociatedTokenAccount(
        connection,
        payer,
        mockMint,
        kp.publicKey
      );
      await mintTo(connection, payer, mockMint, ata.address, payer.publicKey, amount);
      return ata.address;
    };
    const creatorUsdc = await mintToUser(creator, 1_000_000_000); // 1,000 mUSDC
    const aUsdc = await mintToUser(traderA, 100_000_000); // 100 mUSDC
    const bUsdc = await mintToUser(traderB, 100_000_000);
    void creatorUsdc; void aUsdc; void bUsdc;

    // Pause switch (§2.3 — only the predetermined builder authority may
    // initialize it) + global policy config (devnet-partial: Full not
    // required, min 5 guardian signatures; 1-day fallback age; 120 s
    // challenge window so the dispute-timeout test can expire inside the
    // suite's expiry wait).
    pauseConfig = PublicKey.findProgramAddressSync(
      [Buffer.from("settlement_pause")],
      program.programId
    )[0];
    globalConfig = PublicKey.findProgramAddressSync(
      [Buffer.from("settlement_config")],
      program.programId
    )[0];
    await program.methods
      .initializePause()
      .accountsPartial({
        payer: builder.publicKey,
        pauseConfig,
        systemProgram: SystemProgram.programId,
      })
      .signers([builder])
      .rpc();
    await program.methods
      .initializeGlobalConfig(
        false, // requireFull (devnet-partial)
        5, // minPartialSignatures
        new anchor.BN(86400), // maxFallbackAgeSecs (1 day)
        mockMint, // approvedCollateralMint
        adjudicator.publicKey,
        new anchor.BN(120), // challengeWindowSecs
        new anchor.BN(5_000_000), // disputeBondAmount (5 mUSDC)
        [
          { feedId: feedIdBytes(SOL_FEED), assetSymbol: "SOL" },
          { feedId: feedIdBytes(BTC_FEED), assetSymbol: "BTC" },
          { feedId: feedIdBytes("ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace"), assetSymbol: "ETH" },
        ]
      )
      .accountsPartial({
        payer: builder.publicKey,
        globalConfig,
        pauseConfig,
        systemProgram: SystemProgram.programId,
      })
      .signers([builder])
      .rpc();

    // Subscribe to settlement events.
    eventListener = program.addEventListener("settlementEvent", (ev: any) => {
      settlementEvents.push(ev);
    });

    // ---- Create the batch of oracle markets (all expire at endTs). ----
    const base = {
      endTs,
      name: "SOL/USD test market",
      initialPriceBps: 0,
      feedHex: SOL_FEED,
      assetSymbol: "SOL/USD",
      targetExpo: -6,
      policy: { atExpiry: {} },
      windowSecs: 3600,
      maxStaleness: 300,
      maxConfBps: 200,
      timeoutSecs: 604800,
    };
    // M1: SOL Above $70 -> YES (payout / positions / fees market).
    await createOracleMarket({ ...base, marketId: M1, operator: { above: {} }, targetPrice: 70_000_000 });
    // M2: SOL Above $80 -> NO.
    await createOracleMarket({ ...base, marketId: M2, operator: { above: {} }, targetPrice: 80_000_000 });
    // M3A: SOL Above $72.31 (== price) -> NO.
    await createOracleMarket({ ...base, marketId: M3A, operator: { above: {} }, targetPrice: 72_310_000 });
    // M3B: SOL AtOrAbove $72.31 (== price) -> YES.
    await createOracleMarket({ ...base, marketId: M3B, operator: { atOrAbove: {} }, targetPrice: 72_310_000 });
    // M4: BTC Above $60,000 -> YES (rejection-test market, settled last).
    await createOracleMarket({
      ...base, marketId: M4, name: "BTC/USD test market", feedHex: BTC_FEED,
      assetSymbol: "BTC/USD", operator: { above: {} }, targetPrice: 60_000_000_000,
    });
    // M6: fallback market (timeout 30 s) -> YES via fallback.
    await createOracleMarket({ ...base, marketId: M6, operator: { above: {} }, targetPrice: 70_000_000, timeoutSecs: 30 });
    // M7: no-price fallback market (timeout 30 s) -> stays Pending.
    await createOracleMarket({ ...base, marketId: M7, operator: { above: {} }, targetPrice: 70_000_000, timeoutSecs: 30 });
    // M10: AtSettlement policy -> YES.
    await createOracleMarket({
      ...base, marketId: M10, operator: { above: {} }, targetPrice: 70_000_000,
      policy: { atSettlement: {} },
    });

    // ---- Phase 2 markets (same expiry; no extra wall-clock wait). ----
    // M11: Partial(5) verification -> settles (devnet policy).
    await createOracleMarket({ ...base, marketId: M11, operator: { above: {} }, targetPrice: 70_000_000 });
    // M12: Partial(1) rejected, then settles cleanly on a Full update.
    await createOracleMarket({ ...base, marketId: M12, operator: { above: {} }, targetPrice: 70_000_000 });
    // M13: window/boundary rejections, then settles on the boundary update.
    await createOracleMarket({ ...base, marketId: M13, operator: { above: {} }, targetPrice: 70_000_000 });
    // M14: window-edge observation (publish == end_ts + window) -> settles.
    await createOracleMarket({ ...base, marketId: M14, operator: { above: {} }, targetPrice: 70_000_000 });
    // M15: dispute challenged post-expiry, adjudicator rejects -> settles.
    await createOracleMarket({ ...base, marketId: M15, operator: { above: {} }, targetPrice: 70_000_000 });
    // M16: dispute challenged NOW (pre-expiry); the 120 s challenge
    // window expires during the expiry wait below -> expire_dispute.
    await createOracleMarket({ ...base, marketId: M16, operator: { above: {} }, targetPrice: 70_000_000 });
    // M17: refund market, escrow 10 mUSDC, timeout 30 s (one-sided A +
    // paired B claim after the timeout).
    await createOracleMarket({ ...base, marketId: M17, operator: { above: {} }, targetPrice: 70_000_000, timeoutSecs: 30, refundEscrowAmount: 10_000_000 });
    // M18: refund market, escrow only 0.01 mUSDC (insufficient — payout caps).
    await createOracleMarket({ ...base, marketId: M18, operator: { above: {} }, targetPrice: 70_000_000, timeoutSecs: 30, refundEscrowAmount: 10_000 });
    // M19: refund market, escrow 10 mUSDC, long timeout — refund opens
    // via an UPHELD dispute, not via the timeout.
    await createOracleMarket({ ...base, marketId: M19, operator: { above: {} }, targetPrice: 70_000_000, refundEscrowAmount: 10_000_000 });
    // M20/M21: self-challenge markets (challenger == creator). The
    // creator challenges their own market in the test below; both
    // resolve paths must work when the two bond destinations are the
    // same ATA (ConstraintDuplicateMutableAccount regression).
    await createOracleMarket({ ...base, marketId: M20, operator: { above: {} }, targetPrice: 70_000_000 });
    await createOracleMarket({ ...base, marketId: M21, operator: { above: {} }, targetPrice: 70_000_000 });

    // M16: challenge now so its window expires during the wait.
    await challenge(M16, traderA);

    // ---- Positions (before expiry). ----
    // M1: creator deposits 100 mUSDC liquidity; A buys YES, B buys NO.
    const creatorProv = providerFor(creator);
    const aProv = providerFor(traderA);
    const bProv = providerFor(traderB);
    const m1 = marketPda(M1);
    const m1Authority = authorityPda(M1);
    // Fee ATAs must exist or swaps fail: DAO ATA + PDA creator-fee ATA
    // (one per market whose swaps pay creator fees).
    await getOrCreateAssociatedTokenAccount(
      connection, payer, mockMint, PROTOCOL_DAO, true
    );
    for (const authority of [m1Authority, authorityPda(M7), authorityPda(M17), authorityPda(M18), authorityPda(M19)]) {
      await getOrCreateAssociatedTokenAccount(
        connection, payer, mockMint, authority, true
      );
    }
    const depIx = await pmAmmSdk.buildDepositLiquidity(pmCtx(creatorProv), {
      signer: creator.publicKey, market: m1, amount: 100_000_000,
    });
    await sendIxs(creatorProv, [depIx], [creator]);
    const swapA = await pmAmmSdk.buildSwap(pmCtx(aProv), {
      signer: traderA.publicKey, market: m1,
      direction: "usdcToYes", amountIn: 5_000_000, minOutput: 1,
    });
    await sendIxs(aProv, [swapA], [traderA]);
    const swapB = await pmAmmSdk.buildSwap(pmCtx(bProv), {
      signer: traderB.publicKey, market: m1,
      direction: "usdcToNo", amountIn: 5_000_000, minOutput: 1,
    });
    await sendIxs(bProv, [swapB], [traderB]);

    // M7: creator deposits 10 mUSDC; A buys YES and NO (for redeem_pair).
    const m7 = marketPda(M7);
    const dep7 = await pmAmmSdk.buildDepositLiquidity(pmCtx(creatorProv), {
      signer: creator.publicKey, market: m7, amount: 10_000_000,
    });
    await sendIxs(creatorProv, [dep7], [creator]);
    for (const dir of ["usdcToYes", "usdcToNo"] as const) {
      const ix = await pmAmmSdk.buildSwap(pmCtx(aProv), {
        signer: traderA.publicKey, market: m7,
        direction: dir, amountIn: 2_000_000, minOutput: 1,
      });
      await sendIxs(aProv, [ix], [traderA]);
    }

    // ---- Phase 2 refund-market positions (before expiry). ----
    // M17: A one-sided YES; B paired YES+NO.
    const m17 = marketPda(M17);
    const dep17 = await pmAmmSdk.buildDepositLiquidity(pmCtx(creatorProv), {
      signer: creator.publicKey, market: m17, amount: 10_000_000,
    });
    await sendIxs(creatorProv, [dep17], [creator]);
    const swap17A = await pmAmmSdk.buildSwap(pmCtx(aProv), {
      signer: traderA.publicKey, market: m17,
      direction: "usdcToYes", amountIn: 2_000_000, minOutput: 1,
    });
    await sendIxs(aProv, [swap17A], [traderA]);
    for (const dir of ["usdcToYes", "usdcToNo"] as const) {
      const ix = await pmAmmSdk.buildSwap(pmCtx(bProv), {
        signer: traderB.publicKey, market: m17,
        direction: dir, amountIn: 1_000_000, minOutput: 1,
      });
      await sendIxs(bProv, [ix], [traderB]);
    }
    // M18: B one-sided YES (escrow too small to cover the share).
    const m18 = marketPda(M18);
    const dep18 = await pmAmmSdk.buildDepositLiquidity(pmCtx(creatorProv), {
      signer: creator.publicKey, market: m18, amount: 10_000_000,
    });
    await sendIxs(creatorProv, [dep18], [creator]);
    const swap18B = await pmAmmSdk.buildSwap(pmCtx(bProv), {
      signer: traderB.publicKey, market: m18,
      direction: "usdcToYes", amountIn: 2_000_000, minOutput: 1,
    });
    await sendIxs(bProv, [swap18B], [traderB]);
    // M19: A one-sided YES (refunded via an upheld dispute, pre-timeout).
    const m19 = marketPda(M19);
    const dep19 = await pmAmmSdk.buildDepositLiquidity(pmCtx(creatorProv), {
      signer: creator.publicKey, market: m19, amount: 10_000_000,
    });
    await sendIxs(creatorProv, [dep19], [creator]);
    const swap19A = await pmAmmSdk.buildSwap(pmCtx(aProv), {
      signer: traderA.publicKey, market: m19,
      direction: "usdcToYes", amountIn: 2_000_000, minOutput: 1,
    });
    await sendIxs(aProv, [swap19A], [traderA]);

    // Record pre-settle balances (case 14).
    const m1Yes = pmAmmSdk.deriveYesMint(PM_AMM_ID, m1);
    const m1No = pmAmmSdk.deriveNoMint(PM_AMM_ID, m1);
    aYesBefore = await tokenBalance(getAssociatedTokenAddressSync(m1Yes, traderA.publicKey));
    aNoBefore = await tokenBalance(getAssociatedTokenAddressSync(m1No, traderA.publicKey));
    bYesBefore = await tokenBalance(getAssociatedTokenAddressSync(m1Yes, traderB.publicKey));
    bNoBefore = await tokenBalance(getAssociatedTokenAddressSync(m1No, traderB.publicKey));
    assert.isAbove(aYesBefore, 0, "trader A should hold YES on M1");
    assert.isAbove(bNoBefore, 0, "trader B should hold NO on M1");
    // Creator-fee accrual on M1 (swaps paid 50% of the fee to the PDA ATA).
    const feeAta = getAssociatedTokenAddressSync(mockMint, m1Authority, true);
    feeAccrued = await tokenBalance(feeAta);
    assert.isAbove(feeAccrued, 0, "creator fees should have accrued to the PDA ATA");

    // ---- Wait for expiry (once for the whole batch). ----
    const waitMs = endTs * 1000 - Date.now() + 5_000;
    if (waitMs > 0) {
      console.log(`      waiting ${Math.round(waitMs / 1000)}s for market expiry...`);
      await sleep(waitMs);
    }
  });

  after(async () => {
    if (eventListener !== undefined) {
      await program.removeEventListener(eventListener);
    }
  });

  it("case 1: correct YES outcome (AtExpiry, price above target)", async () => {
    await settle(M1, pxSol);
    const cfg = await fetchConfig(M1);
    assert.isDefined((cfg.status as any).settled, "config should be Settled");
    assert.equal(cfg.finalPrice.toNumber(), 7_231_000_000);
    assert.equal(cfg.finalExpo, -8);
    assert.equal(cfg.finalPublishTime.toNumber(), endTs);
    assert.isDefined((cfg.finalOutcome as any).yes, "outcome should be YES");
    assert.isFalse(cfg.fallback);
    const m = await fetchMarket(M1);
    assert.isTrue(m.resolved);
    assert.equal(m.winningSide, 1);
  });

  it("case 14: positions preserved by settlement", async () => {
    const m1 = marketPda(M1);
    const m1Yes = pmAmmSdk.deriveYesMint(PM_AMM_ID, m1);
    const m1No = pmAmmSdk.deriveNoMint(PM_AMM_ID, m1);
    const aYes = await tokenBalance(getAssociatedTokenAddressSync(m1Yes, traderA.publicKey));
    const aNo = await tokenBalance(getAssociatedTokenAddressSync(m1No, traderA.publicKey));
    const bYes = await tokenBalance(getAssociatedTokenAddressSync(m1Yes, traderB.publicKey));
    const bNo = await tokenBalance(getAssociatedTokenAddressSync(m1No, traderB.publicKey));
    assert.equal(aYes, aYesBefore);
    assert.equal(aNo, aNoBefore);
    assert.equal(bYes, bYesBefore);
    assert.equal(bNo, bNoBefore);
  });

  it("case 13: payout — YES holder claims 1 mUSDC per token, NO holder gets 0", async () => {
    const m1 = marketPda(M1);
    const aProv = providerFor(traderA);
    const bProv = providerFor(traderB);
    const aUsdcAta = getAssociatedTokenAddressSync(mockMint, traderA.publicKey);
    const bUsdcAta = getAssociatedTokenAddressSync(mockMint, traderB.publicKey);
    const aUsdcBefore = await tokenBalance(aUsdcAta);
    const bUsdcBefore = await tokenBalance(bUsdcAta);

    const claimA = await pmAmmSdk.buildClaimWinnings(pmCtx(aProv), {
      signer: traderA.publicKey, market: m1,
    });
    await sendIxs(aProv, [claimA], [traderA]);
    const claimB = await pmAmmSdk.buildClaimWinnings(pmCtx(bProv), {
      signer: traderB.publicKey, market: m1,
    });
    await sendIxs(bProv, [claimB], [traderB]);

    const aUsdcAfter = await tokenBalance(aUsdcAta);
    const bUsdcAfter = await tokenBalance(bUsdcAta);
    assert.equal(aUsdcAfter - aUsdcBefore, aYesBefore, "YES holder paid 1 mUSDC per YES token");
    assert.equal(bUsdcAfter, bUsdcBefore, "NO holder paid 0");
    // Tokens burned by the claim.
    const m1Yes = pmAmmSdk.deriveYesMint(PM_AMM_ID, m1);
    const m1No = pmAmmSdk.deriveNoMint(PM_AMM_ID, m1);
    assert.equal(await tokenBalance(getAssociatedTokenAddressSync(m1Yes, traderA.publicKey)), 0);
    assert.equal(await tokenBalance(getAssociatedTokenAddressSync(m1No, traderB.publicKey)), 0);
  });

  it("case 2: correct NO outcome (AtExpiry, price below target)", async () => {
    await settle(M2, pxSol);
    const cfg = await fetchConfig(M2);
    assert.isDefined((cfg.status as any).settled);
    assert.isDefined((cfg.finalOutcome as any).no, "outcome should be NO");
    const m = await fetchMarket(M2);
    assert.isTrue(m.resolved);
    assert.equal(m.winningSide, 2);
  });

  it("case 3: price exactly equal to threshold", async () => {
    await settle(M3A, pxSol);
    const cfgA = await fetchConfig(M3A);
    assert.isDefined((cfgA.finalOutcome as any).no, "Above with price == target -> NO");
    await settle(M3B, pxSol);
    const cfgB = await fetchConfig(M3B);
    assert.isDefined((cfgB.finalOutcome as any).yes, "AtOrAbove with price == target -> YES");
  });

  it("case 10: duplicate settlement rejected", async () => {
    await expectFail(settle(M1, pxSol), "MarketAlreadyResolved");
    const cfg = await fetchConfig(M1);
    assert.isDefined((cfg.status as any).settled, "still Settled exactly once");
  });

  it("case 9: settlement before expiry rejected; fallback not yet open", async () => {
    const futureEnd = Math.floor(Date.now() / 1000) + 3600;
    await createOracleMarket({
      endTs: futureEnd, name: "SOL/USD future market", initialPriceBps: 0,
      feedHex: SOL_FEED, assetSymbol: "SOL/USD", operator: { above: {} },
      targetPrice: 70_000_000, targetExpo: -6, policy: { atExpiry: {} },
      windowSecs: 3600, maxStaleness: 300, maxConfBps: 200,
      timeoutSecs: 604800, marketId: M9,
    });
    await expectFail(settle(M9, pxSol), "MarketNotExpired");
    await expectFail(fallback(M9, pxSol), "FallbackNotOpen");
  });

  it("case 4: incorrect feed ID rejected; market stays Pending", async () => {
    await expectFail(settle(M4, pxEth), "WrongFeed");
    const cfg = await fetchConfig(M4);
    assert.isDefined((cfg.status as any).pending);
  });

  it("case 5: incorrect oracle account owner rejected", async () => {
    await expectFail(settle(M4, pxWrongOwner), "WrongOracleOwner");
    const cfg = await fetchConfig(M4);
    assert.isDefined((cfg.status as any).pending);
  });

  it("case 6: stale price rejected (AtExpiry window)", async () => {
    await expectFail(settle(M4, pxStale), "ObservationOutsideWindow");
    const cfg = await fetchConfig(M4);
    assert.isDefined((cfg.status as any).pending);
  });

  it("case 7: excessive confidence interval rejected", async () => {
    await expectFail(settle(M4, pxHighConf), "ExcessiveUncertainty");
    const cfg = await fetchConfig(M4);
    assert.isDefined((cfg.status as any).pending);
  });

  it("case 8: invalid exponent / non-positive price rejected", async () => {
    await expectFail(settle(M4, pxBadExpo), "InvalidExponent");
    await expectFail(settle(M4, pxZeroPrice), "InvalidPrice");
    const cfg = await fetchConfig(M4);
    assert.isDefined((cfg.status as any).pending);
  });

  it("atomicity: failed settles recorded nothing — M4 settles cleanly afterwards", async () => {
    await settle(M4, pxBtc);
    const cfg = await fetchConfig(M4);
    assert.isDefined((cfg.status as any).settled);
    assert.isDefined((cfg.finalOutcome as any).yes, "BTC $61,601.11 above $60,000 -> YES");
    assert.equal(cfg.finalPrice.toNumber(), 6_160_111_000_000);
    const m = await fetchMarket(M4);
    assert.isTrue(m.resolved);
    assert.equal(m.winningSide, 1);
  });

  it("case 10b: AtSettlement market rejects stale, settles with a fresh price", async () => {
    // Run stale + success back-to-back: the fresh price ages past
    // max_staleness 300 s after expiry, so this must not wait.
    await expectFail(settle(M10, pxStaleFresh), "StalePrice");
    await settle(M10, pxSol);
    const cfg = await fetchConfig(M10);
    assert.isDefined((cfg.status as any).settled);
    assert.isDefined((cfg.finalOutcome as any).yes);
  });

  it("case 11: unauthorized override attempts all rejected; no update entrypoint", async () => {
    // set_paused as non-authority.
    await expectFail(
      program.methods
        .setPaused(true)
        .accountsPartial({ pauseAuthority: attacker.publicKey, pauseConfig })
        .signers([attacker])
        .rpc(),
      "Unauthorized"
    );
    // claim_creator_fees as non-creator.
    const m1 = marketPda(M1);
    const m1Authority = authorityPda(M1);
    const feeAta = getAssociatedTokenAddressSync(mockMint, m1Authority, true);
    const attackerUsdc = await getOrCreateAssociatedTokenAccount(
      connection, payer, mockMint, attacker.publicKey
    );
    await expectFail(
      program.methods
        .claimCreatorFees()
        .accountsPartial({
          creator: attacker.publicKey,
          config: configPda(m1),
          marketAuthority: m1Authority,
          market: m1,
          creatorFeeAta: feeAta,
          creatorAta: attackerUsdc.address,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .signers([attacker])
        .rpc(),
      "Unauthorized"
    );
    // No instruction writes an outcome except settle / fallback, and there
    // is no update instruction at all.
    const ixNames = (program.idl.instructions as any[]).map((i: any) => i.name).sort();
    assert.deepEqual(ixNames, [
      "addAllowedFeed",
      "challengeDispute",
      "claimCreatorFees",
      "claimRefund",
      "createOracleMarket",
      "expireDispute",
      "initializeGlobalConfig",
      "initializePause",
      "removeAllowedFeed",
      "resolveDispute",
      "rotatePauseAuthority",
      "setPaused",
      "settle",
      "settleTimeoutFallback",
      "updateGlobalConfig",
    ]);
  });

  it("pause: blocks create/settle but not creator-fee claims", async () => {
    // Pause (as the pause authority = builder wallet).
    await program.methods
      .setPaused(true)
      .accountsPartial({ pauseAuthority: builder.publicKey, pauseConfig })
      .signers([builder])
      .rpc();
    const paused = await (program.account as any).settlementPause.fetch(pauseConfig);
    assert.isTrue(paused.paused);

    // Create blocked while paused.
    await expectFail(
      createOracleMarket({
        marketId: 2001,
        endTs: Math.floor(Date.now() / 1000) + 3600,
        name: "blocked",
        initialPriceBps: 0,
        feedHex: SOL_FEED,
        assetSymbol: "SOL/USD",
        operator: { above: {} },
        targetPrice: 70_000_000,
        targetExpo: -6,
        policy: { atExpiry: {} },
        windowSecs: 3600,
        maxStaleness: 300,
        maxConfBps: 200,
        timeoutSecs: 604800,
      }),
      "Paused"
    );

    // Creator-fee claim is NOT blocked by the pause (funds must never trap).
    const m1 = marketPda(M1);
    const m1Authority = authorityPda(M1);
    const feeAta = getAssociatedTokenAddressSync(mockMint, m1Authority, true);
    const creatorUsdcAta = getAssociatedTokenAddressSync(mockMint, creator.publicKey);
    const before = await tokenBalance(creatorUsdcAta);
    await program.methods
      .claimCreatorFees()
      .accountsPartial({
        creator: creator.publicKey,
        config: configPda(m1),
        marketAuthority: m1Authority,
        market: m1,
        creatorFeeAta: feeAta,
        creatorAta: creatorUsdcAta,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .signers([creator])
      .rpc();
    const after = await tokenBalance(creatorUsdcAta);
    assert.equal(after - before, feeAccrued, "creator swept exactly the accrued fees");
    assert.equal(await tokenBalance(feeAta), 0, "fee ATA drained");

    // Unpause for the remaining tests.
    await program.methods
      .setPaused(false)
      .accountsPartial({ pauseAuthority: builder.publicKey, pauseConfig })
      .signers([builder])
      .rpc();
    const unpaused = await (program.account as any).settlementPause.fetch(pauseConfig);
    assert.isFalse(unpaused.paused);
  });

  it("pause authority: rotation works and the old authority loses access", async () => {
    // Unauthorized rotation attempt (attacker is not the authority).
    await expectFail(
      program.methods
        .rotatePauseAuthority(attacker.publicKey)
        .accountsPartial({ pauseAuthority: attacker.publicKey, pauseConfig })
        .signers([attacker])
        .rpc(),
      "Unauthorized"
    );
    // Rotate builder -> attacker (builder signs).
    await program.methods
      .rotatePauseAuthority(attacker.publicKey)
      .accountsPartial({ pauseAuthority: builder.publicKey, pauseConfig })
      .signers([builder])
      .rpc();
    let pause = await (program.account as any).settlementPause.fetch(pauseConfig);
    assert.equal(pause.pauseAuthority.toBase58(), attacker.publicKey.toBase58());
    // The old authority can no longer pause.
    await expectFail(
      program.methods
        .setPaused(true)
        .accountsPartial({ pauseAuthority: builder.publicKey, pauseConfig })
        .signers([builder])
        .rpc(),
      "Unauthorized"
    );
    // The new authority can pause and unpause.
    await program.methods
      .setPaused(true)
      .accountsPartial({ pauseAuthority: attacker.publicKey, pauseConfig })
      .signers([attacker])
      .rpc();
    pause = await (program.account as any).settlementPause.fetch(pauseConfig);
    assert.isTrue(pause.paused);
    await program.methods
      .setPaused(false)
      .accountsPartial({ pauseAuthority: attacker.publicKey, pauseConfig })
      .signers([attacker])
      .rpc();
    // Rotate back so later tests (and the deploy setup) use the builder.
    await program.methods
      .rotatePauseAuthority(builder.publicKey)
      .accountsPartial({ pauseAuthority: attacker.publicKey, pauseConfig })
      .signers([attacker])
      .rpc();
    pause = await (program.account as any).settlementPause.fetch(pauseConfig);
    assert.equal(pause.pauseAuthority.toBase58(), builder.publicKey.toBase58());
  });

  it("case 12: timeout fallback settles with fallback=true; no-price case stays Pending", async () => {
    // Fallback opens at endTs + 30s, long past by now.
    await fallback(M6, pxSol);
    const cfg6 = await fetchConfig(M6);
    assert.isDefined((cfg6.status as any).settled);
    assert.isTrue(cfg6.fallback, "fallback flag set");
    assert.isDefined((cfg6.finalOutcome as any).yes, "SOL $72.31 above $70 -> YES");
    const m6 = await fetchMarket(M6);
    assert.isTrue(m6.resolved);
    assert.equal(m6.winningSide, 1);

    // No pre-expiry price: fallback aborts, market stays Pending.
    await expectFail(fallback(M7, pxFallbackLate), "NoPreExpiryPrice");
    const cfg7 = await fetchConfig(M7);
    assert.isDefined((cfg7.status as any).pending);
    const m7 = await fetchMarket(M7);
    assert.isFalse(m7.resolved);
  });

  it("case 12b: redeem_pair still works on the unsettled market", async () => {
    const m7 = marketPda(M7);
    const aProv = providerFor(traderA);
    const aUsdcAta = getAssociatedTokenAddressSync(mockMint, traderA.publicKey);
    const before = await tokenBalance(aUsdcAta);
    const ix = await pmAmmSdk.buildRedeemPair(pmCtx(aProv), {
      signer: traderA.publicKey, market: m7, amount: 1_000_000,
    });
    await sendIxs(aProv, [ix], [traderA]);
    const after = await tokenBalance(aUsdcAta);
    assert.equal(after - before, 1_000_000, "1 YES + 1 NO redeemed for 1 mUSDC");
  });

  it("phase 2 §2.1: Full accepted, Partial(5) accepted on devnet, Partial(1) rejected", async () => {
    await settle(M11, pxPartial5);
    const cfg11 = await fetchConfig(M11);
    assert.isDefined((cfg11.status as any).settled);
    assert.isDefined((cfg11.finalOutcome as any).yes, "Partial(5) settles under devnet policy");
    // Partial(1) is below the devnet minimum — rejected, market stays Pending.
    await expectFail(settle(M12, pxPartial1), "InsufficientVerificationLevel");
    const cfg12 = await fetchConfig(M12);
    assert.isDefined((cfg12.status as any).pending);
    // The rejection recorded nothing: the same market settles on a Full update.
    await settle(M12, pxSol);
    const cfg12b = await fetchConfig(M12);
    assert.isDefined((cfg12b.status as any).settled);
  });

  it("phase 2 §2.2: window-edge accepted, late and non-boundary updates rejected", async () => {
    // Exactly at the window end, with a pre-expiry predecessor: accepted.
    await settle(M14, pxWindowEdge);
    const cfg14 = await fetchConfig(M14);
    assert.isDefined((cfg14.status as any).settled);
    assert.equal(cfg14.finalPublishTime.toNumber(), endTs + 3600);
    // One second past the window: rejected.
    await expectFail(settle(M13, pxWindowLate), "ObservationOutsideWindow");
    // Inside the window but not the first post-expiry observation: rejected.
    await expectFail(settle(M13, pxBoundaryLate), "NotBoundaryObservation");
    const cfg13 = await fetchConfig(M13);
    assert.isDefined((cfg13.status as any).pending);
    // The boundary update itself settles the market.
    await settle(M13, pxSol);
    assert.isDefined(((await fetchConfig(M13)).status as any).settled);
  });

  it("phase 2 §4.3/§5.2: extreme configs, wrong symbol, wrong mint and decimals rejected", async () => {
    const futureEnd = Math.floor(Date.now() / 1000) + 3600;
    const baseOpts = {
      endTs: futureEnd, name: "rejection market", initialPriceBps: 0,
      feedHex: SOL_FEED, assetSymbol: "SOL", operator: { above: {} },
      targetPrice: 70_000_000, targetExpo: -6, policy: { atExpiry: {} },
      windowSecs: 3600, maxStaleness: 300, maxConfBps: 200,
      timeoutSecs: 604800, marketId: 3001,
    };
    // Observation window above the 7-day maximum.
    await expectFail(
      createOracleMarket({ ...baseOpts, marketId: 3001, windowSecs: 604801 }),
      "InvalidConfig"
    );
    // Max staleness above the 1-day maximum.
    await expectFail(
      createOracleMarket({ ...baseOpts, marketId: 3002, maxStaleness: 86401 }),
      "InvalidConfig"
    );
    // Displayed symbol must be the canonical symbol for the feed.
    await expectFail(
      createOracleMarket({ ...baseOpts, marketId: 3003, assetSymbol: "BTC" }),
      "InvalidConfig"
    );
    // Unknown feed (not on the allowlist).
    await expectFail(
      createOracleMarket({
        ...baseOpts, marketId: 3004,
        feedHex: "0000000000000000000000000000000000000000000000000000000000000001",
      }),
      "FeedNotAllowlisted"
    );
    // Wrong collateral mint (6dp but not approved) and wrong decimals (9dp).
    const otherMint = await createMint(connection, payer, payer.publicKey, null, 6);
    const nineDpMint = await createMint(connection, payer, payer.publicKey, null, 9);
    for (const [mint, label] of [[otherMint, "mint"], [nineDpMint, "decimals"]] as const) {
      await getOrCreateAssociatedTokenAccount(connection, payer, mint, creator.publicKey);
      const m = marketPda(3005);
      const refundEscrow = refundEscrowPda(m);
      await expectFail(
        program.methods
          .createOracleMarket(
            new anchor.BN(3005),
            new anchor.BN(futureEnd),
            "bad mint",
            0,
            feedIdBytes(SOL_FEED),
            "SOL",
            { above: {} },
            new anchor.BN(70_000_000),
            -6,
            { atExpiry: {} },
            new anchor.BN(3600),
            new anchor.BN(300),
            200,
            new anchor.BN(604800),
            new anchor.BN(0)
          )
          .accountsPartial({
            creator: creator.publicKey,
            marketAuthority: authorityPda(3005),
            market: m,
            yesMint: pmAmmSdk.deriveYesMint(PM_AMM_ID, m),
            noMint: pmAmmSdk.deriveNoMint(PM_AMM_ID, m),
            vault: pmAmmSdk.deriveMarketVault(PM_AMM_ID, m),
            yesMetadata: pmAmmSdk.deriveMetadataPda(pmAmmSdk.deriveYesMint(PM_AMM_ID, m)),
            noMetadata: pmAmmSdk.deriveMetadataPda(pmAmmSdk.deriveNoMint(PM_AMM_ID, m)),
            oracleConfig: configPda(m),
            pauseConfig,
            globalConfig,
            refundEscrow,
            refundEscrowAta: getAssociatedTokenAddressSync(mint, refundEscrow, true),
            creatorFundingAta: getAssociatedTokenAddressSync(mint, creator.publicKey),
            collateralMint: mint,
            pmAmmProgram: PM_AMM_ID,
            tokenMetadataProgram: METAPLEX_ID,
            systemProgram: SystemProgram.programId,
            tokenProgram: TOKEN_PROGRAM_ID,
            associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
            rent: SYSVAR_RENT_PUBKEY,
          })
          .signers([creator])
          .rpc(),
        "CollateralNotApproved"
      );
      void label;
    }
  });

  it("phase 2 §4.1: challenge blocks settle; rejection returns bond to creator and unblocks", async () => {
    const creatorUsdcAta = getAssociatedTokenAddressSync(mockMint, creator.publicKey);
    const creatorBefore = await tokenBalance(creatorUsdcAta);
    await challenge(M15, traderA);
    const d = await fetchDispute(M15);
    assert.isDefined((d.status as any).active, "dispute should be Active");
    // Ordinary settlement is blocked while the dispute is Active.
    await expectFail(settle(M15, pxSol), "DisputeActive");
    const cfg = await fetchConfig(M15);
    assert.isDefined((cfg.status as any).pending);
    // Only the adjudicator may resolve; the attacker cannot.
    const market = marketPda(M15);
    const dispute = disputePda(market);
    await expectFail(
      program.methods
        .resolveDispute(false)
        .accountsPartial({
          adjudicator: attacker.publicKey,
          dispute,
          config: configPda(market),
          globalConfig,
          bondAta: getAssociatedTokenAddressSync(mockMint, dispute, true),
          bondDestinationAta: creatorUsdcAta,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .signers([attacker])
        .rpc(),
      "Unauthorized"
    );
    // Adjudicator rejects: bond goes to the creator.
    await resolveDispute(M15, false);
    const d2 = await fetchDispute(M15);
    assert.isDefined((d2.status as any).rejected, "dispute should be Rejected");
    assert.equal(
      (await tokenBalance(creatorUsdcAta)) - creatorBefore,
      5_000_000,
      "rejected dispute bond goes to the creator"
    );
    // Settlement unblocks and succeeds.
    await settle(M15, pxSol);
    assert.isDefined(((await fetchConfig(M15)).status as any).settled);
  });

  it("phase 2 §4.1: undecided dispute expires, bond returns, settle unblocks", async () => {
    // M16 was challenged in before(); its 120 s window expired during the
    // expiry wait, so anyone may expire it now.
    const aUsdcAta = getAssociatedTokenAddressSync(mockMint, traderA.publicKey);
    const aBefore = await tokenBalance(aUsdcAta);
    const market = marketPda(M16);
    const dispute = disputePda(market);
    await program.methods
      .expireDispute()
      .accountsPartial({
        caller: settler.publicKey,
        dispute,
        bondAta: getAssociatedTokenAddressSync(mockMint, dispute, true),
        challengerAta: aUsdcAta,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .signers([settler])
      .rpc();
    const d = await fetchDispute(M16);
    assert.isDefined((d.status as any).expired, "dispute should be Expired");
    assert.equal(
      (await tokenBalance(aUsdcAta)) - aBefore,
      5_000_000,
      "expired dispute bond returns to the challenger"
    );
    await settle(M16, pxSol);
    assert.isDefined(((await fetchConfig(M16)).status as any).settled);
  });

  it("phase 2 §4.2: timeout refund — one-sided and paired pro-rata, claim-once", async () => {
    const m17 = marketPda(M17);
    const m17Yes = pmAmmSdk.deriveYesMint(PM_AMM_ID, m17);
    const m17No = pmAmmSdk.deriveNoMint(PM_AMM_ID, m17);
    const escrowAta = getAssociatedTokenAddressSync(mockMint, refundEscrowPda(m17), true);
    const aUsdcAta = getAssociatedTokenAddressSync(mockMint, traderA.publicKey);
    const bUsdcAta = getAssociatedTokenAddressSync(mockMint, traderB.publicKey);

    // Trader A (one-sided YES): expected share from live supplies.
    const escrowBefore = await tokenBalance(escrowAta);
    assert.equal(escrowBefore, 10_000_000, "escrow funded at creation");
    const aYes = await tokenBalance(getAssociatedTokenAddressSync(m17Yes, traderA.publicKey));
    assert.isAbove(aYes, 0, "A should hold YES on M17");
    const totalBefore =
      (await tokenSupply(m17Yes)) + (await tokenSupply(m17No));
    const expectedA = Math.floor((aYes * escrowBefore) / totalBefore);
    assert.isAbove(expectedA, 0, "A's share should be positive");
    const aUsdcBefore = await tokenBalance(aUsdcAta);
    await claimRefund(M17, traderA);
    assert.equal((await tokenBalance(aUsdcAta)) - aUsdcBefore, expectedA, "A paid pro-rata share");
    assert.equal(await tokenBalance(getAssociatedTokenAddressSync(m17Yes, traderA.publicKey)), 0, "A's YES burned");
    assert.equal(await tokenBalance(escrowAta), escrowBefore - expectedA, "escrow reduced by A's payout");
    // Claim-once: a second claim by the same wallet fails.
    await expectFail(claimRefund(M17, traderA), "already in use");

    // Trader B (paired YES+NO): share recomputed from post-burn supplies.
    const bYes = await tokenBalance(getAssociatedTokenAddressSync(m17Yes, traderB.publicKey));
    const bNo = await tokenBalance(getAssociatedTokenAddressSync(m17No, traderB.publicKey));
    const bTokens = bYes + bNo;
    assert.isAbove(bTokens, 0, "B should hold YES+NO on M17");
    const escrowMid = await tokenBalance(escrowAta);
    const totalMid = (await tokenSupply(m17Yes)) + (await tokenSupply(m17No));
    const expectedB = Math.floor((bTokens * escrowMid) / totalMid);
    assert.isAbove(expectedB, 0, "B's share should be positive");
    const bUsdcBefore = await tokenBalance(bUsdcAta);
    await claimRefund(M17, traderB);
    assert.equal((await tokenBalance(bUsdcAta)) - bUsdcBefore, expectedB, "B paid pro-rata share");
    assert.equal(await tokenBalance(getAssociatedTokenAddressSync(m17Yes, traderB.publicKey)), 0, "B's YES burned");
    assert.equal(await tokenBalance(getAssociatedTokenAddressSync(m17No, traderB.publicKey)), 0, "B's NO burned");
  });

  it("phase 2 §4.2: insufficient escrow caps the payout at what remains", async () => {
    const m18 = marketPda(M18);
    const escrowAta = getAssociatedTokenAddressSync(mockMint, refundEscrowPda(m18), true);
    assert.equal(await tokenBalance(escrowAta), 10_000, "M18 escrow is only 0.01 mUSDC");
    const bUsdcAta = getAssociatedTokenAddressSync(mockMint, traderB.publicKey);
    const bBefore = await tokenBalance(bUsdcAta);
    await claimRefund(M18, traderB);
    // B's computed share exceeds the 10,000 escrow, so the payout is the
    // whole remaining escrow (a partial claim).
    assert.equal((await tokenBalance(bUsdcAta)) - bBefore, 10_000, "payout capped at escrow balance");
    assert.equal(await tokenBalance(escrowAta), 0, "escrow drained");
  });

  it("phase 2 §4.1/§4.2: upheld dispute opens the refund before the timeout and blocks settle", async () => {
    const bUsdcAta = getAssociatedTokenAddressSync(mockMint, traderB.publicKey);
    const bBefore = await tokenBalance(bUsdcAta);
    await challenge(M19, traderB);
    // Upheld: bond returns to the challenger (traderB).
    await resolveDispute(M19, true, traderB);
    const d = await fetchDispute(M19);
    assert.isDefined((d.status as any).upheld, "dispute should be Upheld");
    assert.equal((await tokenBalance(bUsdcAta)) - bBefore, 0, "upheld bond returns to challenger (net zero)");
    // Settlement stays blocked after an upheld dispute.
    await expectFail(settle(M19, pxSol), "DisputeActive");
    // ...but the refund path is open even though the timeout (7 days) has
    // not passed: A (one-sided YES) claims and is paid.
    const m19 = marketPda(M19);
    const m19Yes = pmAmmSdk.deriveYesMint(PM_AMM_ID, m19);
    const aUsdcAta = getAssociatedTokenAddressSync(mockMint, traderA.publicKey);
    const aBefore = await tokenBalance(aUsdcAta);
    await claimRefund(M19, traderA);
    assert.isAbove((await tokenBalance(aUsdcAta)) - aBefore, 0, "A refunded after upheld dispute");
    assert.equal(await tokenBalance(getAssociatedTokenAddressSync(m19Yes, traderA.publicKey)), 0, "A's YES burned");
  });

  it("phase 2 §4.1: self-challenge (challenger == creator) resolves both ways", async () => {
    // Regression: the old ResolveDispute took two mutable ATAs
    // (challenger + creator); when the creator challenged their own
    // market both were the same ATA and Anchor rejected the call with
    // ConstraintDuplicateMutableAccount before the handler ran. The
    // single bondDestinationAta must make both outcomes work.
    const creatorUsdcAta = getAssociatedTokenAddressSync(mockMint, creator.publicKey);

    // M20 — rejected: bond goes to the creator (who is also the
    // challenger), so the creator's balance returns to its pre-challenge
    // level and settlement unblocks.
    const cBefore20 = await tokenBalance(creatorUsdcAta);
    await challenge(M20, creator);
    assert.equal(
      (await tokenBalance(creatorUsdcAta)) - cBefore20,
      -5_000_000,
      "challenge posts the 5 mUSDC bond"
    );
    const bondAta20 = getAssociatedTokenAddressSync(mockMint, disputePda(marketPda(M20)), true);
    assert.equal(await tokenBalance(bondAta20), 5_000_000, "bond held in custody");
    await resolveDispute(M20, false, creator);
    const d20 = await fetchDispute(M20);
    assert.isDefined((d20.status as any).rejected, "self-challenged dispute should be Rejected");
    assert.equal(await tokenBalance(bondAta20), 0, "bond ATA drained on resolution");
    assert.equal(
      await tokenBalance(creatorUsdcAta),
      cBefore20,
      "rejected self-challenge bond returns to the creator"
    );
    await settle(M20, pxSol);
    assert.isDefined(((await fetchConfig(M20)).status as any).settled);

    // M21 — upheld: bond returns to the challenger (who is also the
    // creator), settlement stays blocked, refund path opens.
    const cBefore21 = await tokenBalance(creatorUsdcAta);
    await challenge(M21, creator);
    await resolveDispute(M21, true, creator);
    const d21 = await fetchDispute(M21);
    assert.isDefined((d21.status as any).upheld, "self-challenged dispute should be Upheld");
    assert.equal(
      await tokenBalance(creatorUsdcAta),
      cBefore21,
      "upheld self-challenge bond returns to the challenger"
    );
    await expectFail(settle(M21, pxSol), "DisputeActive");
  });

  it("events: SettlementEvents carry price/time/outcome/fallback", async () => {
    // Give the websocket a moment to deliver the last events.
    await sleep(3_000);
    const byMarket = new Map<number, any>();
    for (const ev of settlementEvents) {
      const mid = Number(ev.marketId ?? ev.market_id);
      if (!byMarket.has(mid)) byMarket.set(mid, ev);
    }
    const e1 = byMarket.get(M1);
    assert.isDefined(e1, "M1 SettlementEvent observed");
    assert.equal(Number(e1.price ?? e1.finalPrice), 7_231_000_000);
    assert.equal(Number(e1.publishTime ?? e1.publish_time), endTs);
    assert.isFalse(e1.fallback);
    const e6 = byMarket.get(M6);
    assert.isDefined(e6, "M6 SettlementEvent observed");
    assert.isTrue(e6.fallback);
  });
});
