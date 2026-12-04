/**
 * Regression tests for Finding 2 (Critical): the operation-specific
 * transaction verifier in src/lib/predict/verify.ts.
 *
 * Fixtures are built with the OFFICIAL pm-AMM IDL (Anchor BorshCoder over
 * @pm-amm/sdk/idl/pm_amm.json) so the encoded instruction data is exactly
 * what the on-chain program produces — no hand-written discriminators.
 * The connection is fully mocked; no devnet RPC is hit.
 */
import { describe, expect, it, vi } from "vitest";
import { BN, BorshCoder, type Idl } from "@anchor-lang/core";
import { deriveMarketPda, deriveMarketVault, deriveNoMint, deriveYesMint } from "@pm-amm/sdk";
import pmAmmIdl from "@pm-amm/sdk/idl/pm_amm.json";
import bs58 from "bs58";
import { Keypair, PublicKey, type Connection, type ParsedTransactionWithMeta } from "@solana/web3.js";
import { MUSDC_MINT, PROGRAM_ID } from "@/lib/predict/constants";
import { verifyTransaction, verifyTransactionWithRetry } from "@/lib/predict/verify";

const coder = new BorshCoder(pmAmmIdl as unknown as Idl);

const WALLET = Keypair.generate().publicKey;
const OTHER_WALLET = Keypair.generate().publicKey;
const MARKET_ID = 123;
const MARKET_PDA = deriveMarketPda(PROGRAM_ID, MARKET_ID);
const YES_MINT = deriveYesMint(PROGRAM_ID, MARKET_PDA);
const NO_MINT = deriveNoMint(PROGRAM_ID, MARKET_PDA);
const VAULT = deriveMarketVault(PROGRAM_ID, MARKET_PDA);

function dummyKey(): PublicKey {
  return Keypair.generate().publicKey;
}

function swapData(direction: string, amountIn: number, minOutput: number): string {
  // IDL enum variants are PascalCase; args are snake_case (as in the IDL).
  const variant = direction.charAt(0).toUpperCase() + direction.slice(1);
  const bytes = coder.instruction.encode("swap", {
    direction: { [variant]: {} },
    amount_in: new BN(amountIn),
    min_output: new BN(minOutput),
  });
  return bs58.encode(Buffer.from(bytes));
}

function claimData(): string {
  return bs58.encode(Buffer.from(coder.instruction.encode("claim_winnings", { amount: new BN(1) })));
}

function accrueData(): string {
  return bs58.encode(Buffer.from(coder.instruction.encode("accrue", {})));
}

interface IxFixture {
  programId: PublicKey;
  accounts: PublicKey[];
  data: string;
}

function swapIx(marketPda: PublicKey = MARKET_PDA, signer: PublicKey = WALLET): IxFixture {
  return {
    programId: PROGRAM_ID,
    // IDL account order for `swap`: signer, market, collateral_mint, yes_mint,
    // no_mint, vault, user_collateral, user_yes, user_no, dao_usdc, token_program.
    accounts: [
      signer,
      marketPda,
      MUSDC_MINT,
      YES_MINT,
      NO_MINT,
      VAULT,
      dummyKey(),
      dummyKey(),
      dummyKey(),
      dummyKey(),
      dummyKey(),
    ],
    data: swapData("usdcToYes", 5_000_000, 4_000_000),
  };
}

function claimIx(marketPda: PublicKey = MARKET_PDA, signer: PublicKey = WALLET): IxFixture {
  return {
    programId: PROGRAM_ID,
    // IDL account order for `claim_winnings`: signer, market,
    // collateral_mint, yes_mint, no_mint, vault, user_yes, user_no,
    // user_collateral, token_program.
    accounts: [
      signer,
      marketPda,
      MUSDC_MINT,
      YES_MINT,
      NO_MINT,
      VAULT,
      dummyKey(),
      dummyKey(),
      dummyKey(),
      dummyKey(),
    ],
    data: claimData(),
  };
}

function bal(mint: PublicKey, owner: PublicKey, amount: number, accountIndex = 0) {
  return {
    accountIndex,
    mint: mint.toBase58(),
    owner: owner.toBase58(),
    uiTokenAmount: { amount: String(amount), decimals: 6, uiAmount: amount / 1e6 },
  };
}

interface TxOpts {
  instructions: IxFixture[];
  pre: ReturnType<typeof bal>[];
  post: ReturnType<typeof bal>[];
  signer?: PublicKey;
  err?: unknown;
  /** Solana network fee in lamports (tx.meta.fee). */
  fee?: number;
}

function makeTx({ instructions, pre, post, signer = WALLET, err = null, fee }: TxOpts) {
  return {
    slot: 12345,
    transaction: {
      message: {
        instructions,
        accountKeys: [
          { pubkey: signer, signer: true, writable: true },
          { pubkey: MARKET_PDA, signer: false, writable: true },
        ],
      },
    },
    meta: { err, preTokenBalances: pre, postTokenBalances: post, ...(fee !== undefined ? { fee } : {}) },
  } as unknown as ParsedTransactionWithMeta;
}

function mockConnection(tx: ParsedTransactionWithMeta | null): Connection {
  return {
    getParsedTransaction: vi.fn().mockResolvedValue(tx),
  } as unknown as Connection;
}

const SWAP_PRE = [
  bal(MUSDC_MINT, WALLET, 10_000_000, 0),
  bal(YES_MINT, WALLET, 0, 1),
];
const SWAP_POST = [
  bal(MUSDC_MINT, WALLET, 5_000_000, 0), // -5,000,000 == amount_in
  bal(YES_MINT, WALLET, 4_500_000, 1), // +4,500,000 >= min_output 4,000,000
];

// Claim: YES burn 8,000,000, NO burn 2,000,000, mUSDC payout +8,000,000
// (payout equals the YES burn — the winning side).
const CLAIM_PRE = [
  bal(YES_MINT, WALLET, 8_000_000, 0),
  bal(NO_MINT, WALLET, 2_000_000, 1),
  bal(MUSDC_MINT, WALLET, 1_000_000, 2),
];
const CLAIM_POST = [
  bal(YES_MINT, WALLET, 0, 0),
  bal(NO_MINT, WALLET, 0, 1),
  bal(MUSDC_MINT, WALLET, 9_000_000, 2),
];

describe("verifyTransaction — operation-specific verification (Finding 2)", () => {
  it("accepts a valid swap: right market, direction, amount_in and deltas", async () => {
    const tx = makeTx({ instructions: [swapIx()], pre: SWAP_PRE, post: SWAP_POST });
    const result = await verifyTransaction(mockConnection(tx), "sig", {
      expectedSigner: WALLET.toBase58(),
      expected: {
        operation: "swap",
        marketId: MARKET_ID,
        side: "yes",
        direction: "usdcToYes",
        amountMicro: 5_000_000,
      },
    });
    // The verifier returns the ACTUAL on-chain deltas (Workstream B): the
    // record route stores these, never a client-supplied quote.
    expect(result).toEqual({
      ok: true,
      slot: 12345,
      swap: {
        inputMicro: 5_000_000,
        outputMicro: 4_500_000,
        inputMint: MUSDC_MINT.toBase58(),
        outputMint: YES_MINT.toBase58(),
        minOutputMicro: 4_000_000,
        txFeeLamports: null,
      },
    });
  });

  it("returns the Solana network fee from tx.meta.fee when present", async () => {
    const tx = makeTx({ instructions: [swapIx()], pre: SWAP_PRE, post: SWAP_POST, fee: 5000 });
    const result = await verifyTransaction(mockConnection(tx), "sig", {
      expectedSigner: WALLET.toBase58(),
      expected: {
        operation: "swap",
        marketId: MARKET_ID,
        side: "yes",
        direction: "usdcToYes",
        amountMicro: 5_000_000,
      },
    });
    expect(result.ok).toBe(true);
    expect(result.swap?.txFeeLamports).toBe(5000);
    expect(result.swap?.outputMicro).toBe(4_500_000);
  });

  it("fails closed when an output delta exceeds Number.MAX_SAFE_INTEGER", async () => {
    const hugePost = [
      bal(MUSDC_MINT, WALLET, 5_000_000, 0),
      // +9,007,199,254,740,993 micro-units: above the safe-integer range,
      // so the verifier must refuse rather than return a lossy number.
      { ...bal(YES_MINT, WALLET, 0, 1), uiTokenAmount: { amount: "9007199254740993", decimals: 6, uiAmount: 9007199254740993 } },
    ];
    const tx = makeTx({ instructions: [swapIx()], pre: SWAP_PRE, post: hugePost });
    const result = await verifyTransaction(mockConnection(tx), "sig", {
      expectedSigner: WALLET.toBase58(),
      expected: {
        operation: "swap",
        marketId: MARKET_ID,
        side: "yes",
        direction: "usdcToYes",
        amountMicro: 5_000_000,
      },
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/MAX_SAFE_INTEGER/);
  });

  it("rejects a swap for a DIFFERENT market", async () => {
    const otherMarket = deriveMarketPda(PROGRAM_ID, 999);
    const tx = makeTx({ instructions: [swapIx(otherMarket)], pre: SWAP_PRE, post: SWAP_POST });
    const result = await verifyTransaction(mockConnection(tx), "sig", {
      expectedSigner: WALLET.toBase58(),
      expected: {
        operation: "swap",
        marketId: MARKET_ID,
        side: "yes",
        direction: "usdcToYes",
        amountMicro: 5_000_000,
      },
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/different market/);
  });

  it("rejects a non-swap PREDICT instruction presented as a swap", async () => {
    // A claimWinnings instruction (and, in a second case, an accrue) must not
    // satisfy a swap claim for the same market.
    const claimAsSwap = makeTx({ instructions: [claimIx()], pre: CLAIM_PRE, post: CLAIM_POST });
    const claimResult = await verifyTransaction(mockConnection(claimAsSwap), "sig", {
      expectedSigner: WALLET.toBase58(),
      expected: {
        operation: "swap",
        marketId: MARKET_ID,
        side: "yes",
        direction: "usdcToYes",
        amountMicro: 5_000_000,
      },
    });
    expect(claimResult.ok).toBe(false);
    expect(claimResult.error).toMatch(/no swap instruction/);

    const accrueIx: IxFixture = {
      programId: PROGRAM_ID,
      accounts: [WALLET, MARKET_PDA],
      data: accrueData(),
    };
    const accrueAsSwap = makeTx({ instructions: [accrueIx], pre: SWAP_PRE, post: SWAP_POST });
    const accrueResult = await verifyTransaction(mockConnection(accrueAsSwap), "sig", {
      expectedSigner: WALLET.toBase58(),
      expected: {
        operation: "swap",
        marketId: MARKET_ID,
        side: "yes",
        direction: "usdcToYes",
        amountMicro: 5_000_000,
      },
    });
    expect(accrueResult.ok).toBe(false);
    expect(accrueResult.error).toMatch(/no swap instruction/);
    expect(accrueResult.error).toMatch(/accrue/);
  });

  it("rejects a swap whose decoded amount_in differs from the submitted amount", async () => {
    const ix = swapIx();
    ix.data = swapData("usdcToYes", 6_000_000, 4_000_000);
    const tx = makeTx({ instructions: [ix], pre: SWAP_PRE, post: SWAP_POST });
    const result = await verifyTransaction(mockConnection(tx), "sig", {
      expectedSigner: WALLET.toBase58(),
      expected: {
        operation: "swap",
        marketId: MARKET_ID,
        side: "yes",
        direction: "usdcToYes",
        amountMicro: 5_000_000,
      },
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/amount_in mismatch/);
  });

  it("rejects a swap whose decoded direction differs from the submitted direction", async () => {
    const ix = swapIx();
    ix.data = swapData("usdcToNo", 5_000_000, 4_000_000);
    const tx = makeTx({ instructions: [ix], pre: SWAP_PRE, post: SWAP_POST });
    const result = await verifyTransaction(mockConnection(tx), "sig", {
      expectedSigner: WALLET.toBase58(),
      expected: {
        operation: "swap",
        marketId: MARKET_ID,
        side: "yes",
        direction: "usdcToYes",
        amountMicro: 5_000_000,
      },
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/direction mismatch/);
  });

  it("rejects a swap whose output delta is below the signed min_output", async () => {
    const lowOutPost = [
      bal(MUSDC_MINT, WALLET, 5_000_000, 0),
      bal(YES_MINT, WALLET, 3_000_000, 1), // +3,000,000 < min_output 4,000,000
    ];
    const tx = makeTx({ instructions: [swapIx()], pre: SWAP_PRE, post: lowOutPost });
    const result = await verifyTransaction(mockConnection(tx), "sig", {
      expectedSigner: WALLET.toBase58(),
      expected: {
        operation: "swap",
        marketId: MARKET_ID,
        side: "yes",
        direction: "usdcToYes",
        amountMicro: 5_000_000,
      },
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/below the signed min_output/);
  });

  it("rejects a swap signed by the WRONG wallet", async () => {
    const tx = makeTx({
      instructions: [swapIx(MARKET_PDA, OTHER_WALLET)],
      pre: SWAP_PRE,
      post: SWAP_POST,
      signer: OTHER_WALLET,
    });
    const result = await verifyTransaction(mockConnection(tx), "sig", {
      expectedSigner: WALLET.toBase58(),
      expected: {
        operation: "swap",
        marketId: MARKET_ID,
        side: "yes",
        direction: "usdcToYes",
        amountMicro: 5_000_000,
      },
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/not signed by the expected wallet/);
  });

  it("accepts a valid claim: both sides burned, payout equals the winning burn", async () => {
    const tx = makeTx({ instructions: [claimIx()], pre: CLAIM_PRE, post: CLAIM_POST });
    const result = await verifyTransaction(mockConnection(tx), "sig", {
      expectedSigner: WALLET.toBase58(),
      expected: { operation: "claim", marketId: MARKET_ID },
    });
    expect(result).toEqual({
      ok: true,
      slot: 12345,
      claim: {
        yesBurnMicro: 8_000_000,
        noBurnMicro: 2_000_000,
        payoutMicro: 8_000_000,
        winningSide: "yes",
      },
    });
  });

  it("returns the actual burns and payout when the NO side wins", async () => {
    // NO burn 2,000,000, YES burn 8,000,000, payout +2,000,000 (= NO burn).
    const noWinPost = [
      bal(YES_MINT, WALLET, 0, 0),
      bal(NO_MINT, WALLET, 0, 1),
      bal(MUSDC_MINT, WALLET, 3_000_000, 2),
    ];
    const tx = makeTx({ instructions: [claimIx()], pre: CLAIM_PRE, post: noWinPost });
    const result = await verifyTransaction(mockConnection(tx), "sig", {
      expectedSigner: WALLET.toBase58(),
      expected: { operation: "claim", marketId: MARKET_ID },
    });
    expect(result.ok).toBe(true);
    expect(result.claim).toEqual({
      yesBurnMicro: 8_000_000,
      noBurnMicro: 2_000_000,
      payoutMicro: 2_000_000,
      winningSide: "no",
    });
  });

  it("reports winningSide null when both burns equal the payout", async () => {
    const tiedPre = [
      bal(YES_MINT, WALLET, 3_000_000, 0),
      bal(NO_MINT, WALLET, 3_000_000, 1),
      bal(MUSDC_MINT, WALLET, 1_000_000, 2),
    ];
    const tiedPost = [
      bal(YES_MINT, WALLET, 0, 0),
      bal(NO_MINT, WALLET, 0, 1),
      bal(MUSDC_MINT, WALLET, 4_000_000, 2),
    ];
    const tx = makeTx({ instructions: [claimIx()], pre: tiedPre, post: tiedPost });
    const result = await verifyTransaction(mockConnection(tx), "sig", {
      expectedSigner: WALLET.toBase58(),
      expected: { operation: "claim", marketId: MARKET_ID },
    });
    expect(result.ok).toBe(true);
    expect(result.claim?.winningSide).toBeNull();
    expect(result.claim?.payoutMicro).toBe(3_000_000);
  });

  it("rejects a claim for a DIFFERENT market", async () => {
    const otherMarket = deriveMarketPda(PROGRAM_ID, 999);
    const tx = makeTx({ instructions: [claimIx(otherMarket)], pre: CLAIM_PRE, post: CLAIM_POST });
    const result = await verifyTransaction(mockConnection(tx), "sig", {
      expectedSigner: WALLET.toBase58(),
      expected: { operation: "claim", marketId: MARKET_ID },
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/different market/);
  });

  it("rejects a claim whose payout matches neither side's burn", async () => {
    const wrongPayoutPost = [
      bal(YES_MINT, WALLET, 0, 0),
      bal(NO_MINT, WALLET, 0, 1),
      bal(MUSDC_MINT, WALLET, 6_000_000, 2), // +5,000,000; burns are 8M / 2M
    ];
    const tx = makeTx({ instructions: [claimIx()], pre: CLAIM_PRE, post: wrongPayoutPost });
    const result = await verifyTransaction(mockConnection(tx), "sig", {
      expectedSigner: WALLET.toBase58(),
      expected: { operation: "claim", marketId: MARKET_ID },
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/payout mismatch/);
  });

  it("rejects a non-claim PREDICT instruction presented as a claim", async () => {
    const tx = makeTx({ instructions: [swapIx()], pre: SWAP_PRE, post: SWAP_POST });
    const result = await verifyTransaction(mockConnection(tx), "sig", {
      expectedSigner: WALLET.toBase58(),
      expected: { operation: "claim", marketId: MARKET_ID },
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/no claim_winnings instruction/);
  });

  it("keeps the legacy generic check working when no expected operation is passed", async () => {
    const tx = makeTx({ instructions: [swapIx()], pre: SWAP_PRE, post: SWAP_POST });
    const result = await verifyTransaction(mockConnection(tx), "sig", {
      expectedSigner: WALLET.toBase58(),
    });
    expect(result).toEqual({ ok: true, slot: 12345 });
  });

  it("rejects a failed transaction even with a matching instruction", async () => {
    const tx = makeTx({
      instructions: [swapIx()],
      pre: SWAP_PRE,
      post: SWAP_POST,
      err: { InstructionError: [0, "Custom"] },
    });
    const result = await verifyTransaction(mockConnection(tx), "sig", {
      expectedSigner: WALLET.toBase58(),
      expected: {
        operation: "swap",
        marketId: MARKET_ID,
        side: "yes",
        direction: "usdcToYes",
        amountMicro: 5_000_000,
      },
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/failed on-chain/);
  });

  it("rejects a missing transaction", async () => {
    const result = await verifyTransaction(mockConnection(null), "sig", {
      expectedSigner: WALLET.toBase58(),
      expected: {
        operation: "swap",
        marketId: MARKET_ID,
        side: "yes",
        direction: "usdcToYes",
        amountMicro: 5_000_000,
      },
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/not found/);
  });
});

// Regression: a slow RPC can miss a transaction that has in fact landed, so
// the client-side verify step retries the transient cases instead of
// reporting a confirmed trade as failed.
describe("verifyTransactionWithRetry", () => {
  const expected = {
    expectedSigner: WALLET.toBase58(),
    expected: {
      operation: "swap" as const,
      marketId: MARKET_ID,
      side: "yes" as const,
      direction: "usdcToYes",
      amountMicro: 5_000_000,
    },
  };
  const noSleep = () => Promise.resolve();

  function seqConnection(values: (ParsedTransactionWithMeta | null | Error)[]): {
    connection: Connection;
    calls: () => number;
  } {
    let calls = 0;
    const fn = vi.fn().mockImplementation(() => {
      calls++;
      const next = values[Math.min(calls - 1, values.length - 1)];
      if (next instanceof Error) return Promise.reject(next);
      return Promise.resolve(next);
    });
    return { connection: { getParsedTransaction: fn } as unknown as Connection, calls: () => calls };
  }

  it("succeeds when the tx appears after a not-found (slow indexing)", async () => {
    const tx = makeTx({ instructions: [swapIx()], pre: SWAP_PRE, post: SWAP_POST });
    const { connection, calls } = seqConnection([null, tx]);
    const result = await verifyTransactionWithRetry(connection, "sig", expected, {
      attempts: 4,
      sleep: noSleep,
    });
    expect(result).toEqual({
      ok: true,
      slot: 12345,
      swap: {
        inputMicro: 5_000_000,
        outputMicro: 4_500_000,
        inputMint: MUSDC_MINT.toBase58(),
        outputMint: YES_MINT.toBase58(),
        minOutputMicro: 4_000_000,
        txFeeLamports: null,
      },
    });
    expect(calls()).toBe(2);
  });

  it("succeeds when an RPC fetch error precedes the tx", async () => {
    const tx = makeTx({ instructions: [swapIx()], pre: SWAP_PRE, post: SWAP_POST });
    const { connection } = seqConnection([new Error("fetch failed"), tx]);
    const result = await verifyTransactionWithRetry(connection, "sig", expected, {
      attempts: 4,
      sleep: noSleep,
    });
    expect(result.ok).toBe(true);
  });

  it("gives up after the configured attempts when the tx never appears", async () => {
    const { connection, calls } = seqConnection([null]);
    const result = await verifyTransactionWithRetry(connection, "sig", expected, {
      attempts: 3,
      sleep: noSleep,
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/not found/);
    expect(calls()).toBe(3);
  });

  it("fails fast on a confirmed on-chain failure (meta.err) — no retry", async () => {
    const failed = makeTx({
      instructions: [swapIx()],
      pre: SWAP_PRE,
      post: SWAP_POST,
      err: { InstructionError: [0, "Custom"] },
    });
    const { connection, calls } = seqConnection([failed]);
    const result = await verifyTransactionWithRetry(connection, "sig", expected, {
      attempts: 4,
      sleep: noSleep,
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/failed on-chain/);
    expect(calls()).toBe(1);
  });

  it("fails fast on a definitive mismatch (wrong market) — no retry", async () => {
    const otherMarket = deriveMarketPda(PROGRAM_ID, 999);
    const tx = makeTx({ instructions: [swapIx(otherMarket)], pre: SWAP_PRE, post: SWAP_POST });
    const { connection, calls } = seqConnection([tx]);
    const result = await verifyTransactionWithRetry(connection, "sig", expected, {
      attempts: 4,
      sleep: noSleep,
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/different market/);
    expect(calls()).toBe(1);
  });
});
