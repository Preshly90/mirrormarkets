/**
 * Shared helpers for Route Handlers: JSON responses, the 503
 * "Supabase not configured" guard, and SIWS session extraction.
 */
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { PublicKey } from "@solana/web3.js";
import { getServiceClient } from "@/lib/supabase/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/types";
import { verifySessionJwt, type SessionWallet } from "@/lib/auth/session";

export function json(data: unknown, status = 200): NextResponse {
  return NextResponse.json(data, { status });
}

export function err(message: string, status = 400): NextResponse {
  return NextResponse.json({ error: message }, { status });
}

export const NOT_CONFIGURED = "Supabase is not configured. Set NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY, then run supabase/migrations/*.sql.";

/**
 * Service-role client, or a 503 response when Supabase is unconfigured.
 * Returns [client, null] on success, [null, response] when unavailable.
 */
export function serviceOr503(): [SupabaseClient<Database>, null] | [null, NextResponse] {
  try {
    return [getServiceClient(), null];
  } catch {
    return [null, err(NOT_CONFIGURED, 503)];
  }
}

/** Wallet address from the Authorization: Bearer <SIWS JWT> header. */
export function sessionWallet(req: NextRequest): SessionWallet | null {
  const auth = req.headers.get("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : null;
  return verifySessionJwt(token);
}

/** Require a session; returns the wallet or a 401 response. */
export function requireSession(req: NextRequest): [SessionWallet, null] | [null, NextResponse] {
  const session = sessionWallet(req);
  if (!session) return [null, err("SIWS session required. Sign in with your wallet first.", 401)];
  return [session, null];
}

/** Validate a base58 Solana address; returns it normalized or null. */
export function validWallet(value: unknown): string | null {
  if (typeof value !== "string" || !value) return null;
  try {
    return new PublicKey(value).toBase58();
  } catch {
    return null;
  }
}

export async function readJson(req: NextRequest): Promise<Record<string, unknown>> {
  try {
    const body = (await req.json()) as unknown;
    return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
