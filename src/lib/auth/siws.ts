/**
 * Sign-In With Solana (SIWS) — message format + Ed25519 verification.
 * Shared between client (signing) and server (verifying). No Node-only deps
 * here so the client bundle stays clean; the server UUID derivation lives in
 * supabase/server.ts.
 */
import nacl from "tweetnacl";
import { PublicKey } from "@solana/web3.js";

// The domain MUST be the production origin host (mirrormarkets.vercel.app).
// Phantom (mobile, and Chrome + Phantom app) refuses to show a signature
// request when the domain in the sign-in message does not match the
// requesting app's origin — the bare name "mirrormarkets" failed on the Copy
// page 2026-12-04 with "the domain in the sign-in message does not match
// the requesting app's origin", blocking SIWS sign-in entirely. The server
// verifies the message byte-for-byte with the same siwsMessage(), so client
// and server change together; already-issued JWTs are unaffected.
export const SIWS_DOMAIN = "mirrormarkets.vercel.app";
export const SIWS_STATEMENT = "Sign in to MirrorMarkets (Solana Devnet - play money only).";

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
