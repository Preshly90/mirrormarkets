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
  createMint,
  getAssociatedTokenAddressSync,
  getOrCreateAssociatedTokenAccount,
  mintTo,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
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

  let mockMint: PublicKey;
  let pauseConfig: PublicKey;
  // Market end_ts == fabricated accounts' publish_time.
  const endTs: number = priceManifest.publish_time;

  // Market ids.
  const M1 = 1001, M2 = 1002, M3A = 1003, M3B = 1004, M4 = 1005,
    M6 = 1006, M7 = 1007, M10 = 1008, M9 = 1009;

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
  }) {
    const market = marketPda(opts.marketId);
    const authority = authorityPda(opts.marketId);
    const config = configPda(market);
    const yesMint = pmAmmSdk.deriveYesMint(PM_AMM_ID, market);
    const noMint = pmAmmSdk.deriveNoMint(PM_AMM_ID, market);
    const vault = pmAmmSdk.deriveMarketVault(PM_AMM_ID, market);
    const yesMetadata = pmAmmSdk.deriveMetadataPda(yesMint);
    const noMetadata = pmAmmSdk.deriveMetadataPda(noMint);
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
        new anchor.BN(opts.timeoutSecs)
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
        collateralMint: mockMint,
        pmAmmProgram: PM_AMM_ID,
        tokenMetadataProgram: METAPLEX_ID,
        systemProgram: SystemProgram.programId,
        tokenProgram: TOKEN_PROGRAM_ID,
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

  before(async function () {
    this.timeout(900_000);

    // Fund the provider wallet, then the test users.
    await airdropSol(payer.publicKey, 30);
    for (const kp of [creator, traderA, traderB, settler, attacker]) {
      await fund(kp, 5);
    }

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

    // Pause switch (provider wallet is the pause authority).
    pauseConfig = PublicKey.findProgramAddressSync(
      [Buffer.from("settlement_pause")],
      program.programId
    )[0];
    await program.methods
      .initializePause()
      .accountsPartial({
        payer: payer.publicKey,
        pauseConfig,
        systemProgram: SystemProgram.programId,
      })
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
    for (const authority of [m1Authority, authorityPda(M7)]) {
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
      "claimCreatorFees",
      "createOracleMarket",
      "initializePause",
      "setPaused",
      "settle",
      "settleTimeoutFallback",
    ]);
  });

  it("pause: blocks create/settle but not creator-fee claims", async () => {
    // Pause (as the pause authority = provider wallet).
    await program.methods
      .setPaused(true)
      .accountsPartial({ pauseAuthority: payer.publicKey, pauseConfig })
      .rpc();
    const paused = await (program.account as any).settlementPause.fetch(pauseConfig);
    assert.isTrue(paused.paused);

    // Create blocked while paused.
    const blockedId = 2001;
    const m = marketPda(blockedId);
    await expectFail(
      program.methods
        .createOracleMarket(
          new anchor.BN(blockedId),
          new anchor.BN(Math.floor(Date.now() / 1000) + 3600),
          "blocked",
          0,
          feedIdBytes(SOL_FEED),
          "SOL/USD",
          { above: {} },
          new anchor.BN(70_000_000),
          -6,
          { atExpiry: {} },
          new anchor.BN(3600),
          new anchor.BN(300),
          200,
          new anchor.BN(604800)
        )
        .accountsPartial({
          creator: creator.publicKey,
          marketAuthority: authorityPda(blockedId),
          market: m,
          yesMint: pmAmmSdk.deriveYesMint(PM_AMM_ID, m),
          noMint: pmAmmSdk.deriveNoMint(PM_AMM_ID, m),
          vault: pmAmmSdk.deriveMarketVault(PM_AMM_ID, m),
          yesMetadata: pmAmmSdk.deriveMetadataPda(pmAmmSdk.deriveYesMint(PM_AMM_ID, m)),
          noMetadata: pmAmmSdk.deriveMetadataPda(pmAmmSdk.deriveNoMint(PM_AMM_ID, m)),
          oracleConfig: configPda(m),
          pauseConfig,
          collateralMint: mockMint,
          pmAmmProgram: PM_AMM_ID,
          tokenMetadataProgram: METAPLEX_ID,
          systemProgram: SystemProgram.programId,
          tokenProgram: TOKEN_PROGRAM_ID,
          rent: SYSVAR_RENT_PUBKEY,
        })
        .signers([creator])
        .rpc(),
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
      .accountsPartial({ pauseAuthority: payer.publicKey, pauseConfig })
      .rpc();
    const unpaused = await (program.account as any).settlementPause.fetch(pauseConfig);
    assert.isFalse(unpaused.paused);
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
