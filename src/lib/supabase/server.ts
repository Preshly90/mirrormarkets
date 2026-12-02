/**
 * Supabase SERVER helpers. Server-only: service-role key + JWT secret never
 * reach the browser. The service-role client bypasses RLS and is used only in
 * Route Handlers after the server has verified whatever the user claims.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { createHash, createHmac } from "node:crypto";
import type { Database } from "./types";

let serviceClient: SupabaseClient<Database> | null = null;

/** Service-role client (bypasses RLS). Server only. */
export function getServiceClient(): SupabaseClient<Database> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error("Supabase is not configured (missing URL or service-role key).");
  }
  if (!serviceClient) {
    serviceClient = createClient<Database>(url, key, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
  }
  return serviceClient;
}

/**
 * Deterministic UUID v5 for a wallet address (RFC 4122, SHA-1, URL namespace).
 * The profile id IS this UUID, so the server can compute a wallet's identity
 * without a lookup, and RLS policies can use auth.uid() = profiles.id.
 */
const UUID_NAMESPACE_URL = "6ba7b811-9dad-11d1-80b4-00c04fd430c8";

export function walletUuid(walletAddress: string): string {
  const ns = Buffer.from(UUID_NAMESPACE_URL.replace(/-/g, ""), "hex");
  const hash = createHash("sha1")
    .update(ns)
    .update(walletAddress, "utf8")
    .digest();
  const bytes = Buffer.from(hash.subarray(0, 16));
  bytes[6] = (bytes[6] & 0x0f) | 0x50; // version 5
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // variant 10
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function base64url(input: Buffer | string): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/**
 * Mint a Supabase session JWT for a verified wallet (HS256, signed with
 * SUPABASE_JWT_SECRET). API routes verify it themselves (verifySessionJwt)
 * and write with the service-role client — the browser deliberately holds no
 * Supabase Auth session, because GoTrue looks the JWT's `sub` up in
 * auth.users and wallet-derived UUIDs have no row there. 24h expiry.
 */
export function mintSessionJwt(walletAddress: string): string {
  const secret = process.env.SUPABASE_JWT_SECRET;
  if (!secret) throw new Error("SUPABASE_JWT_SECRET is not configured.");
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64url(
    JSON.stringify({
      sub: walletUuid(walletAddress),
      wallet_address: walletAddress,
      role: "authenticated",
      aud: "authenticated",
      iat: now,
      exp: now + 86_400,
    }),
  );
  const signature = base64url(createHmac("sha256", secret).update(`${header}.${payload}`).digest());
  return `${header}.${payload}.${signature}`;
}
