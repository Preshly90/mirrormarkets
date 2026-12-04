import { describe, expect, it } from "vitest";
import { Keypair, PublicKey, type Connection } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { MUSDC_MINT } from "@/lib/predict/constants";
import {
  REFUND_CLAIM_DISCRIMINATOR,
  decodeRefundClaimAccount,
  fetchRefundState,
  refundEscrowAta,
  refundEscrowPda,
  resolveRefundUiState,
  type RefundEligibilityInput,
} from "@/lib/predict/oracle";

const MARKET_PDA = new PublicKey("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE");
const CLAIMANT = Keypair.generate().publicKey;

/** Build a well-formed RefundClaim account buffer (Borsh, IDL order). */
function refundClaimFixture(over: Partial<{
  marketId: bigint;
  tokensBurned: bigint;
  amountPaid: bigint;
  claimedTs: bigint;
}> = {}): Buffer {
  const buf = Buffer.alloc(104);
  Buffer.from(REFUND_CLAIM_DISCRIMINATOR).copy(buf, 0);
  buf.writeBigUInt64LE(over.marketId ?? BigInt(42), 8);
  MARKET_PDA.toBuffer().copy(buf, 16);
  CLAIMANT.toBuffer().copy(buf, 48);
  buf.writeBigUInt64LE(over.tokensBurned ?? BigInt(10), 80);
  buf.writeBigUInt64LE(over.amountPaid ?? BigInt(1_000_000), 88);
  buf.writeBigInt64LE(over.claimedTs ?? BigInt(1_765_000_000), 96);
  return buf;
}

describe("decodeRefundClaimAccount — claim-once record (§4.2)", () => {
  it("decodes a well-formed claim", () => {
    const claim = decodeRefundClaimAccount(refundClaimFixture());
    expect(claim).not.toBeNull();
    expect(claim?.marketId).toBe(42);
    expect(claim?.marketPda).toBe(MARKET_PDA.toBase58());
    expect(claim?.claimant).toBe(CLAIMANT.toBase58());
    expect(claim?.tokensBurned).toBe(BigInt(10));
    expect(claim?.amountPaidMicro).toBe(BigInt(1_000_000));
    expect(claim?.claimedTs).toBe(1_765_000_000);
  });

  it("returns null for empty, short, or foreign accounts", () => {
    expect(decodeRefundClaimAccount(Buffer.alloc(0))).toBeNull();
    expect(decodeRefundClaimAccount(Buffer.alloc(50))).toBeNull();
    const wrongDisc = refundClaimFixture();
    wrongDisc[0] = 0;
    expect(decodeRefundClaimAccount(wrongDisc)).toBeNull();
  });
});

describe("refundEscrowAta — escrow is the ATA balance, not its existence", () => {
  it("derives the ATA of the refund-escrow PDA for the mUSDC mint", () => {
    const [escrow] = refundEscrowPda(MARKET_PDA);
    expect(refundEscrowAta(MARKET_PDA).toBase58()).toBe(
      getAssociatedTokenAddressSync(MUSDC_MINT, escrow, true).toBase58(),
    );
  });
});

describe("resolveRefundUiState — the §4.2 rule, in program priority order", () => {
  const base: RefundEligibilityInput = {
    settled: false,
    timeoutPassed: false,
    dispute: "none",
    escrowBalanceMicro: BigInt(10_000_000),
    holdsTokens: true,
    alreadyClaimed: false,
  };

  it("settled is never refundable, whatever else holds", () => {
    expect(
      resolveRefundUiState({
        ...base,
        settled: true,
        timeoutPassed: true,
        dispute: "upheld",
      }),
    ).toBe("settled");
  });

  it("an Active dispute blocks settlement and refunds", () => {
    expect(
      resolveRefundUiState({ ...base, dispute: "active", timeoutPassed: true }),
    ).toBe("dispute-active");
  });

  it("an already-claimed wallet is done", () => {
    expect(
      resolveRefundUiState({
        ...base,
        timeoutPassed: true,
        alreadyClaimed: true,
      }),
    ).toBe("refund-claimed");
  });

  it("a zero escrow pays nothing, even with the trigger met", () => {
    expect(
      resolveRefundUiState({
        ...base,
        timeoutPassed: true,
        escrowBalanceMicro: BigInt(0),
      }),
    ).toBe("no-escrow");
    expect(
      resolveRefundUiState({
        ...base,
        dispute: "upheld",
        escrowBalanceMicro: BigInt(0),
      }),
    ).toBe("no-escrow");
  });

  it("no trigger yet means not-yet-eligible, even with a funded escrow", () => {
    expect(resolveRefundUiState(base)).toBe("not-yet-eligible");
    expect(
      resolveRefundUiState({ ...base, dispute: "rejected" }),
    ).toBe("not-yet-eligible");
    expect(
      resolveRefundUiState({ ...base, dispute: "expired" }),
    ).toBe("not-yet-eligible");
  });

  it("timeout passed + funded escrow + tokens + not claimed is eligible", () => {
    expect(
      resolveRefundUiState({ ...base, timeoutPassed: true }),
    ).toBe("refund-eligible");
  });

  it("an upheld dispute opens the refund before the timeout", () => {
    expect(
      resolveRefundUiState({ ...base, dispute: "upheld" }),
    ).toBe("refund-eligible");
  });

  it("a rejected/expired dispute plus the timeout is eligible via the timeout", () => {
    expect(
      resolveRefundUiState({
        ...base,
        dispute: "rejected",
        timeoutPassed: true,
      }),
    ).toBe("refund-eligible");
  });

  it("trigger met but the wallet holds no tokens is not eligible", () => {
    expect(
      resolveRefundUiState({
        ...base,
        timeoutPassed: true,
        holdsTokens: false,
      }),
    ).toBe("not-yet-eligible");
  });

  it("unreadable signals resolve to unknown — never a guessed refund", () => {
    // No wallet connected: holdings and claim status are unknown.
    expect(
      resolveRefundUiState({
        ...base,
        timeoutPassed: true,
        holdsTokens: null,
        alreadyClaimed: null,
      }),
    ).toBe("unknown");
    // Escrow balance unreadable.
    expect(
      resolveRefundUiState({
        ...base,
        timeoutPassed: true,
        escrowBalanceMicro: null,
      }),
    ).toBe("unknown");
    // Dispute state unreadable (cannot prove it is not Active).
    expect(
      resolveRefundUiState({
        ...base,
        timeoutPassed: true,
        dispute: "unknown",
      }),
    ).toBe("unknown");
  });
});

// ---- fetchRefundState with a fake connection (no network) -----------------

type FakeAccount = { data: Buffer } | null;

function fakeConnection(opts: {
  /** base58 -> account data (null = account does not exist). */
  accounts?: Record<string, FakeAccount>;
  /** base58 -> raw token amount string. Missing = RPC error (no account). */
  balances?: Record<string, string>;
  /** base58 -> raw supply string. Missing = RPC error. */
  supplies?: Record<string, string>;
  /** Throw from getAccountInfo (RPC down) instead of answering. */
  throwOnAccountInfo?: boolean;
}): Connection {
  const accounts = opts.accounts ?? {};
  const balances = opts.balances ?? {};
  const supplies = opts.supplies ?? {};
  return {
    getAccountInfo: async (address: PublicKey) => {
      if (opts.throwOnAccountInfo) throw new Error("rpc down");
      const hit = accounts[address.toBase58()];
      return hit === undefined ? null : hit;
    },
    getTokenAccountBalance: async (address: PublicKey) => {
      const amount = balances[address.toBase58()];
      if (amount === undefined) throw new Error("account not found");
      return {
        context: { slot: 1 },
        value: { amount, decimals: 6, uiAmount: Number(amount) / 1e6 },
      };
    },
    getTokenSupply: async (address: PublicKey) => {
      const amount = supplies[address.toBase58()];
      if (amount === undefined) throw new Error("account not found");
      return {
        context: { slot: 1 },
        value: { amount, decimals: 6, uiAmount: Number(amount) / 1e6 },
      };
    },
  } as unknown as Connection;
}

describe("fetchRefundState — read-only chain reads (§4.2)", () => {
  it("a missing escrow ATA reads as a zero escrow (pre-Phase-2 market)", async () => {
    const state = await fetchRefundState(
      fakeConnection({}),
      MARKET_PDA,
      null,
    );
    expect(state.escrowBalanceMicro).toBe(BigInt(0));
    expect(state.dispute).toBe("none");
    expect(state.alreadyClaimed).toBeNull();
    expect(state.walletYesMicro).toBeNull();
    expect(state.estimatedRefundMicro).toBeNull();
    expect(
      resolveRefundUiState({
        settled: false,
        timeoutPassed: true,
        dispute: state.dispute,
        escrowBalanceMicro: state.escrowBalanceMicro,
        holdsTokens: null,
        alreadyClaimed: state.alreadyClaimed,
      }),
    ).toBe("no-escrow");
  });

  it("reads escrow, holdings, supplies and estimates the pro-rata share", async () => {
    const escrowAta = refundEscrowAta(MARKET_PDA);
    const { deriveYesMint, deriveNoMint } = await import("@pm-amm/sdk");
    const { PROGRAM_ID } = await import("@/lib/predict/constants");
    const yesMint = deriveYesMint(PROGRAM_ID, MARKET_PDA);
    const noMint = deriveNoMint(PROGRAM_ID, MARKET_PDA);
    const yesAta = getAssociatedTokenAddressSync(yesMint, CLAIMANT);
    const noAta = getAssociatedTokenAddressSync(noMint, CLAIMANT);
    const state = await fetchRefundState(
      fakeConnection({
        accounts: { [escrowAta.toBase58()]: { data: Buffer.alloc(0) } },
        balances: {
          [escrowAta.toBase58()]: "10000000",
          [yesAta.toBase58()]: "10",
          [noAta.toBase58()]: "0",
        },
        supplies: {
          [yesMint.toBase58()]: "100",
          [noMint.toBase58()]: "0",
        },
      }),
      MARKET_PDA,
      CLAIMANT,
    );
    expect(state.escrowBalanceMicro).toBe(BigInt(10_000_000));
    expect(state.alreadyClaimed).toBe(false);
    expect(state.claim).toBeNull();
    expect(state.walletYesMicro).toBe(BigInt(10));
    expect(state.walletNoMicro).toBe(BigInt(0));
    // 10 tokens * 10,000,000 escrow / 100 total supply = 1,000,000.
    expect(state.estimatedRefundMicro).toBe(BigInt(1_000_000));
    expect(
      resolveRefundUiState({
        settled: false,
        timeoutPassed: true,
        dispute: state.dispute,
        escrowBalanceMicro: state.escrowBalanceMicro,
        holdsTokens: true,
        alreadyClaimed: state.alreadyClaimed,
      }),
    ).toBe("refund-eligible");
  });

  it("an existing RefundClaim record reads as already claimed, with the payout", async () => {
    const { refundClaimPda } = await import("@/lib/predict/oracle");
    const [claimPda] = refundClaimPda(MARKET_PDA, CLAIMANT);
    const state = await fetchRefundState(
      fakeConnection({
        accounts: { [claimPda.toBase58()]: { data: refundClaimFixture() } },
      }),
      MARKET_PDA,
      CLAIMANT,
    );
    expect(state.alreadyClaimed).toBe(true);
    expect(state.claim?.amountPaidMicro).toBe(BigInt(1_000_000));
    expect(state.claim?.tokensBurned).toBe(BigInt(10));
    expect(
      resolveRefundUiState({
        settled: false,
        timeoutPassed: true,
        dispute: state.dispute,
        escrowBalanceMicro: BigInt(10_000_000),
        holdsTokens: true,
        alreadyClaimed: state.alreadyClaimed,
      }),
    ).toBe("refund-claimed");
  });

  it("an RPC failure on the escrow read resolves to unknown, not to zero", async () => {
    const state = await fetchRefundState(
      fakeConnection({ throwOnAccountInfo: true }),
      MARKET_PDA,
      CLAIMANT,
    );
    expect(state.escrowBalanceMicro).toBeNull();
    expect(state.dispute).toBe("unknown");
    expect(
      resolveRefundUiState({
        settled: false,
        timeoutPassed: true,
        dispute: state.dispute,
        escrowBalanceMicro: state.escrowBalanceMicro,
        holdsTokens: true,
        alreadyClaimed: false,
      }),
    ).toBe("unknown");
  });
});
