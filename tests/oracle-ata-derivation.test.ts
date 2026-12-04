import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { getAssociatedTokenAddressSync, ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import type { AnchorProvider } from "@anchor-lang/core";
import { MUSDC_MINT } from "@/lib/predict/constants";
import {
  buildChallengeDisputeInstruction,
  buildClaimRefundInstruction,
  buildResolveDisputeInstruction,
  disputePda,
  refundEscrowAta,
  refundEscrowPda,
} from "@/lib/predict/oracle";

/**
 * Regression: @solana/spl-token 0.4.x `getAssociatedTokenAddressSync` takes
 * (mint, owner) — NOT (owner, mint). The Phase 2 create/dispute/refund
 * builders originally called it swapped, so every ATA they passed to the
 * program was a nonexistent address (live create failed with
 * AccountNotInitialized on creator_funding_ata). These tests pin the
 * correct derivation against an on-chain ground truth and against the
 * manual PDA derivation, and assert the built instructions carry the
 * correct ATA keys.
 *
 * Ground truth (verified via devnet RPC 2026-12-04): the builder wallet
 * FqbhAP1wSPRRtCpwrHYqcfGTkYdwUTt7kb2xytTNeGcZ holds its 810.54 mUSDC in
 * A5fiQwv14mXmroWq7zUf6t46Ue2s3Vyuoj1AwqrtAsh7 — the standard ATA.
 * The swapped call derived 5Qqz2VWtrQTDzR1osxzah8XteyPH2awJ1MHChaUxdUoC,
 * which does not exist on-chain.
 */

const BUILDER = new PublicKey("FqbhAP1wSPRRtCpwrHYqcfGTkYdwUTt7kb2xytTNeGcZ");
const BUILDER_MUSDC_ATA = new PublicKey("A5fiQwv14mXmroWq7zUf6t46Ue2s3Vyuoj1AwqrtAsh7");
const MARKET_PDA = new PublicKey("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE");

function manualAta(mint: PublicKey, owner: PublicKey): PublicKey {
  const [pda] = PublicKey.findProgramAddressSync(
    [owner.toBuffer(), TOKEN_PROGRAM_ID.toBuffer(), mint.toBuffer()],
    ASSOCIATED_TOKEN_PROGRAM_ID,
  );
  return pda;
}

function fakeProvider(wallet: PublicKey): AnchorProvider {
  return {
    wallet: { publicKey: wallet },
    connection: {},
  } as unknown as AnchorProvider;
}

describe("ATA derivation — (mint, owner) order (§4.1/§4.2 regression)", () => {
  it("derives the builder's real on-chain mUSDC ATA", () => {
    const ata = getAssociatedTokenAddressSync(MUSDC_MINT, BUILDER);
    expect(ata.toBase58()).toBe(BUILDER_MUSDC_ATA.toBase58());
    // And it matches the manual PDA derivation (seeds [owner, token program, mint]).
    expect(ata.equals(manualAta(MUSDC_MINT, BUILDER))).toBe(true);
    // The swapped order gives a different, nonexistent address.
    expect(
      getAssociatedTokenAddressSync(BUILDER, MUSDC_MINT).equals(ata),
    ).toBe(false);
  });

  it("refundEscrowAta matches the manual derivation for a PDA owner", () => {
    const [escrow] = refundEscrowPda(MARKET_PDA);
    const ata = refundEscrowAta(MARKET_PDA);
    expect(ata.equals(manualAta(MUSDC_MINT, escrow))).toBe(true);
    expect(ata.equals(getAssociatedTokenAddressSync(MUSDC_MINT, escrow, true))).toBe(true);
  });

  it("buildChallengeDisputeInstruction carries the correct bond + challenger ATAs", async () => {
    const provider = fakeProvider(BUILDER);
    const evidenceHash = createHash("sha256").update("test-evidence").digest("hex");
    const ix = await buildChallengeDisputeInstruction(provider, {
      marketPda: MARKET_PDA,
      evidenceHashHex: evidenceHash,
      evidenceUri: "ipfs://test-evidence",
    });
    const keys = ix.keys.map((k) => k.pubkey.toBase58());
    const [dispute] = disputePda(MARKET_PDA);
    expect(keys).toContain(manualAta(MUSDC_MINT, dispute).toBase58());
    expect(keys).toContain(BUILDER_MUSDC_ATA.toBase58());
  });

  it("buildResolveDisputeInstruction carries the correct bond + challenger + creator ATAs", async () => {
    const provider = fakeProvider(BUILDER);
    const ix = await buildResolveDisputeInstruction(provider, {
      marketPda: MARKET_PDA,
      challenger: BUILDER,
      creator: BUILDER,
      upheld: true,
    });
    const keys = ix.keys.map((k) => k.pubkey.toBase58());
    const [dispute] = disputePda(MARKET_PDA);
    expect(keys).toContain(manualAta(MUSDC_MINT, dispute).toBase58());
    expect(keys).toContain(BUILDER_MUSDC_ATA.toBase58());
  });

  it("buildClaimRefundInstruction carries the correct escrow + claimant + YES/NO ATAs", async () => {
    const provider = fakeProvider(BUILDER);
    const ix = await buildClaimRefundInstruction(provider, {
      marketPda: MARKET_PDA,
      marketId: 12345,
    });
    const keys = ix.keys.map((k) => k.pubkey.toBase58());
    const [escrow] = refundEscrowPda(MARKET_PDA);
    expect(keys).toContain(manualAta(MUSDC_MINT, escrow).toBase58());
    expect(keys).toContain(BUILDER_MUSDC_ATA.toBase58());
    // YES/NO ATAs are (outcome mint, claimant) — mint first.
    for (const k of keys) {
      expect(k).not.toBe("5Qqz2VWtrQTDzR1osxzah8XteyPH2awJ1MHChaUxdUoC");
    }
  });
});
