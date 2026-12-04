/**
 * Tests for the backfill swap decoder (src/lib/predict/backfill.ts):
 * - A real IDL-encoded swap instruction decodes to the right market PDA,
 *   direction and amount_in (all six directions).
 * - A transaction with no PREDICT instruction, or with only a non-swap
 *   PREDICT instruction, decodes to "no swap".
 * - Two swap instructions fail closed (amounts cannot be attributed).
 * - An undecodable PREDICT instruction fails closed.
 * - priceBpsForTrade matches the record route's definition (buy: in/out,
 *   sell: out/in, cross-side: null) and sideForDirection maps all six.
 */
import { describe, expect, it } from "vitest";
import { BN, BorshCoder, type Idl } from "@anchor-lang/core";
import bs58 from "bs58";
import { Keypair, PublicKey } from "@solana/web3.js";
import pmAmmIdl from "@pm-amm/sdk/idl/pm_amm.json";
import { PROGRAM_ID } from "@/lib/predict/constants";
import {
  decodeSwapFromTransaction,
  priceBpsForTrade,
  sideForDirection,
} from "@/lib/predict/backfill";
import { encodeSwapIx, fakeParsedTx, swapInstruction } from "./backfill-helpers";

const SIGNER = Keypair.generate().publicKey.toBase58();
const MARKET_PDA = Keypair.generate().publicKey.toBase58();

describe("decodeSwapFromTransaction", () => {
  it("decodes a usdcToYes swap to its market PDA, direction and amount", () => {
    const tx = fakeParsedTx({
      instructions: [swapInstruction(MARKET_PDA, SIGNER, "UsdcToYes", 5_000_000, 4_500_000)],
    });
    const result = decodeSwapFromTransaction(tx as never);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.swap.marketPda).toBe(MARKET_PDA);
    expect(result.swap.direction).toBe("usdcToYes");
    expect(result.swap.amountIn).toBe(BigInt(5_000_000));
    expect(result.swap.minOutput).toBe(BigInt(4_500_000));
  });

  it("decodes all six directions", () => {
    const cases = [
      ["UsdcToYes", "usdcToYes"],
      ["UsdcToNo", "usdcToNo"],
      ["YesToUsdc", "yesToUsdc"],
      ["NoToUsdc", "noToUsdc"],
      ["YesToNo", "yesToNo"],
      ["NoToYes", "noToYes"],
    ] as const;
    for (const [encoded, decoded] of cases) {
      const tx = fakeParsedTx({
        instructions: [swapInstruction(MARKET_PDA, SIGNER, encoded, 100, 90)],
      });
      const result = decodeSwapFromTransaction(tx as never);
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.swap.direction).toBe(decoded);
    }
  });

  it("ignores non-PREDICT instructions and returns the swap", () => {
    const otherProgram = Keypair.generate().publicKey;
    const tx = fakeParsedTx({
      instructions: [
        { programId: otherProgram, data: "aaaa", accounts: [] },
        swapInstruction(MARKET_PDA, SIGNER, "UsdcToNo", 500_000_000, 600_000_000),
      ],
    });
    const result = decodeSwapFromTransaction(tx as never);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.swap.direction).toBe("usdcToNo");
      expect(result.swap.amountIn).toBe(BigInt(500_000_000));
    }
  });

  it("reports no swap when the transaction has no PREDICT instruction", () => {
    const tx = fakeParsedTx({ instructions: [] });
    const result = decodeSwapFromTransaction(tx as never);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/No PREDICT swap/);
  });

  it("fails closed on two swap instructions", () => {
    const tx = fakeParsedTx({
      instructions: [
        swapInstruction(MARKET_PDA, SIGNER, "UsdcToYes", 5_000_000, 4_500_000),
        swapInstruction(MARKET_PDA, SIGNER, "UsdcToYes", 5_000_000, 4_500_000),
      ],
    });
    const result = decodeSwapFromTransaction(tx as never);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/2 swap instructions/);
  });

  it("fails closed on an undecodable PREDICT instruction", () => {
    const tx = fakeParsedTx({
      instructions: [
        {
          programId: PROGRAM_ID,
          data: "this-is-not-valid-instruction-data",
          accounts: [new PublicKey(SIGNER), new PublicKey(MARKET_PDA)],
        },
      ],
    });
    const result = decodeSwapFromTransaction(tx as never);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/Could not decode/);
  });

  it("fails closed when a PREDICT instruction has no data string", () => {
    const tx = fakeParsedTx({
      instructions: [{ programId: PROGRAM_ID, accounts: [] }],
    });
    const result = decodeSwapFromTransaction(tx as never);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/no decodable data/);
  });

  it("ignores a decodable non-swap PREDICT instruction", () => {
    // A claim_winnings instruction encodes fine but is not a swap.
    const coder = new BorshCoder(pmAmmIdl as unknown as Idl);
    const data = bs58.encode(
      Buffer.from(coder.instruction.encode("claim_winnings", { amount: new BN(1_000_000) })),
    );
    const tx = fakeParsedTx({
      instructions: [
        {
          programId: PROGRAM_ID,
          data,
          accounts: [new PublicKey(SIGNER), new PublicKey(MARKET_PDA)],
        },
      ],
    });
    const result = decodeSwapFromTransaction(tx as never);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/No PREDICT swap/);
  });
});

describe("sideForDirection / priceBpsForTrade", () => {
  it("maps all six directions to their side", () => {
    expect(sideForDirection("usdcToYes")).toBe("yes");
    expect(sideForDirection("usdcToNo")).toBe("no");
    expect(sideForDirection("yesToUsdc")).toBe("yes");
    expect(sideForDirection("noToUsdc")).toBe("no");
    expect(sideForDirection("yesToNo")).toBe("yes");
    expect(sideForDirection("noToYes")).toBe("no");
    expect(sideForDirection("sideways")).toBeNull();
  });

  it("prices buys as in/out and sells as out/in, cross-side as null", () => {
    // The user's real Dec 3 trade: 5,000,000 in -> 7,347,884 out.
    expect(priceBpsForTrade("usdcToYes", 5_000_000, 7_347_884)).toBe(6805);
    // The user's real Dec 4 trade: 500,000,000 in -> 622,031,925 out.
    expect(priceBpsForTrade("usdcToNo", 500_000_000, 622_031_925)).toBe(8038);
    expect(priceBpsForTrade("yesToUsdc", 4_000_000, 3_000_000)).toBe(7500);
    expect(priceBpsForTrade("yesToNo", 4_000_000, 4_000_000)).toBeNull();
    expect(priceBpsForTrade("noToYes", 4_000_000, 4_000_000)).toBeNull();
    expect(priceBpsForTrade("usdcToYes", 5_000_000, 0)).toBeNull();
  });

  it("keeps the unused bs58 import honest", () => {
    expect(encodeSwapIx("UsdcToYes", 1, 1).length).toBeGreaterThan(0);
  });
});
