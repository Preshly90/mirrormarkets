/**
 * Shared builders for backfill tests. The swap instruction bytes are
 * encoded with the REAL BorshCoder over the official pm-AMM IDL, so the
 * decoder under test sees exactly what the chain produces — only the
 * surrounding transaction envelope is fabricated.
 *
 * This file is NOT a test (no .test.ts suffix) — vitest does not collect it.
 */
import { BN, BorshCoder, type Idl } from "@anchor-lang/core";
import bs58 from "bs58";
import { PublicKey } from "@solana/web3.js";
import pmAmmIdl from "@pm-amm/sdk/idl/pm_amm.json";
import { PROGRAM_ID } from "@/lib/predict/constants";

const coder = new BorshCoder(pmAmmIdl as unknown as Idl);

/** Base58-encoded bytes of a real `swap` instruction. */
export function encodeSwapIx(
  direction: "UsdcToYes" | "UsdcToNo" | "YesToUsdc" | "NoToUsdc" | "YesToNo" | "NoToYes",
  amountIn: number,
  minOutput: number,
): string {
  const data = coder.instruction.encode("swap", {
    direction: { [direction]: {} },
    amount_in: new BN(amountIn),
    min_output: new BN(minOutput),
  });
  return bs58.encode(Buffer.from(data));
}

/** One top-level instruction entry as getParsedTransaction returns it. */
export function swapInstruction(
  marketPda: string,
  signer: string,
  direction: Parameters<typeof encodeSwapIx>[0],
  amountIn: number,
  minOutput: number,
) {
  return {
    programId: PROGRAM_ID,
    data: encodeSwapIx(direction, amountIn, minOutput),
    accounts: [new PublicKey(signer), new PublicKey(marketPda)],
  };
}

export interface FakeTxOpts {
  slot?: number;
  blockTime?: number | null;
  /** Top-level instructions (use swapInstruction() for the swap). */
  instructions?: unknown[];
}

/**
 * Minimal ParsedTransactionWithMeta shape for the decoder: only
 * transaction.message.instructions, slot and blockTime are read.
 */
export function fakeParsedTx(opts: FakeTxOpts = {}): unknown {
  return {
    slot: opts.slot ?? 123,
    blockTime: opts.blockTime ?? 1_796_264_513,
    meta: { err: null },
    transaction: {
      message: {
        accountKeys: [],
        instructions: opts.instructions ?? [],
      },
    },
  };
}

/** Minimal MarketAccount shape for the backfill route (BN-like numbers). */
export function fakeMarketAccount(opts: {
  marketId?: number;
  name?: string;
  authority?: string;
  endTs?: number;
  resolved?: boolean;
  winningSide?: number;
} = {}) {
  const nameBytes = new Uint8Array(64);
  const encoded = new TextEncoder().encode(opts.name ?? "Test market");
  nameBytes.set(encoded.subarray(0, 64));
  return {
    marketId: { toNumber: () => opts.marketId ?? 69793227030882 },
    name: nameBytes,
    authority: new PublicKey(opts.authority ?? "DenDv9473DimiQojN8WMc86QiBDXsKPMj7p9Mu9Xmmny"),
    endTs: { toNumber: () => opts.endTs ?? 1_797_768_000 },
    resolved: opts.resolved ?? false,
    winningSide: opts.winningSide ?? 0,
  };
}
