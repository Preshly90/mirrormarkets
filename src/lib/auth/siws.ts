/**
 * Sign-In With Solana (SIWS) — message format + Ed25519 verification.
 * Shared between client (signing) and server (verifying). No Node-only deps
 * here so the client bundle stays clean; the server UUID derivation lives in
 * supabase/server.ts.
 */
import nacl from "tweetnacl";
import { PublicKey } from "@solana/web3.js";

export const SIWS_DOMAIN = "mirrormarkets";
export const SIWS_STATEMENT = "Sign in to MirrorMarkets (Solana Devnet — play money only).";

/** The exact message the wallet signs. The server verifies this byte-for-byte. */
export function siwsMessage(walletAddress: string, nonce: string): string {
  return [
    `${SIWS_DOMAIN} wants you to sign in with your Solana account:`,
    walletAddress,
    "",
    SIWS_STATEMENT,
    "",
    `Nonce: ${nonce}`,
  ].join("\n");
}

/** Verify an Ed25519 signature over the SIWS message. Returns false on any error. */
export function verifySiwsSignature(
  walletAddress: string,
  nonce: string,
  signatureBase64: string,
): boolean {
  try {
    const pubkey = new PublicKey(walletAddress);
    const message = new TextEncoder().encode(siwsMessage(walletAddress, nonce));
    const signature = Buffer.from(signatureBase64, "base64");
    if (signature.length !== 64) return false;
    return nacl.sign.detached.verify(message, signature, pubkey.toBytes());
  } catch {
    return false;
  }
}
