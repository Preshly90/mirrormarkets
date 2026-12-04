/**
 * SIWS session JWT verification (server). The JWT is minted by
 * mintSessionJwt() in supabase/server.ts (HS256, SUPABASE_JWT_SECRET,
 * sub = walletUuid, wallet_address claim, 24h expiry, aud "authenticated").
 * The server verifies it here — never trust a wallet address the frontend
 * merely claims.
 *
 * Strictness (hardened 2026-12-04, Phase 1 Workstream A):
 * - Header alg MUST be HS256 — alg:none / other algs are rejected before
 *   the signature is even checked, so a header that lies about the
 *   algorithm can never select a different verification path.
 * - exp is REQUIRED and must be in the future — a correctly-signed token
 *   without exp used to be accepted forever; it is now rejected.
 * - aud MUST be "authenticated" — tokens minted for another audience
 *   (e.g. a Supabase Auth JWT) are rejected even if the signature checks.
 * - No iss is set or checked: mintSessionJwt never set one, and requiring
 *   it would invalidate every currently-valid session for no gain — this
 *   app has a single issuer and the shared secret is the trust anchor;
 *   aud already binds the token to this audience.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { walletUuid } from "@/lib/supabase/server";

export interface SessionWallet {
  walletAddress: string;
  walletId: string;
}

function base64urlDecode(input: string): Buffer {
  const b64 = input.replace(/-/g, "+").replace(/_/g, "/");
  return Buffer.from(b64, "base64");
}

export function verifySessionJwt(token: string | null | undefined): SessionWallet | null {
  if (!token) return null;
  const secret = process.env.SUPABASE_JWT_SECRET;
  if (!secret) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [header, payload, signature] = parts;
  // The header must declare HS256. Reject alg:none / any other algorithm
  // BEFORE verifying the signature, so a lying header can never select a
  // different verification path.
  let headerClaims: { alg?: string };
  try {
    headerClaims = JSON.parse(base64urlDecode(header).toString("utf8")) as typeof headerClaims;
  } catch {
    return null;
  }
  if (headerClaims.alg !== "HS256") return null;
  const expected = createHmac("sha256", secret)
    .update(`${header}.${payload}`)
    .digest();
  let actual: Buffer;
  try {
    actual = base64urlDecode(signature);
  } catch {
    return null;
  }
  if (actual.length !== expected.length) return null;
  if (!timingSafeEqual(actual, expected)) return null;
  let claims: { sub?: string; wallet_address?: string; exp?: number; aud?: string };
  try {
    claims = JSON.parse(base64urlDecode(payload).toString("utf8")) as typeof claims;
  } catch {
    return null;
  }
  if (!claims.wallet_address || !claims.sub) return null;
  if (claims.sub !== walletUuid(claims.wallet_address)) return null;
  // exp is REQUIRED: a token without one never expires and is rejected.
  if (typeof claims.exp !== "number" || claims.exp < Math.floor(Date.now() / 1000)) return null;
  // aud binds the token to this app's session audience.
  if (claims.aud !== "authenticated") return null;
  return { walletAddress: claims.wallet_address, walletId: claims.sub };
}
