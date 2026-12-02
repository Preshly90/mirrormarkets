/**
 * SIWS session JWT verification (server). The JWT is minted by
 * mintSessionJwt() in supabase/server.ts (HS256, SUPABASE_JWT_SECRET,
 * sub = walletUuid, wallet_address claim, 24h expiry). The server verifies
 * it here — never trust a wallet address the frontend merely claims.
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
  let claims: { sub?: string; wallet_address?: string; exp?: number };
  try {
    claims = JSON.parse(base64urlDecode(payload).toString("utf8")) as typeof claims;
  } catch {
    return null;
  }
  if (!claims.wallet_address || !claims.sub) return null;
  if (claims.sub !== walletUuid(claims.wallet_address)) return null;
  if (typeof claims.exp === "number" && claims.exp < Math.floor(Date.now() / 1000)) return null;
  return { walletAddress: claims.wallet_address, walletId: claims.sub };
}
