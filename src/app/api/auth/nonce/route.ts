/**
 * POST /api/auth/nonce — issue a single-use SIWS nonce (10-minute expiry).
 * 503 when Supabase is not configured.
 */
import { randomBytes } from "node:crypto";
import type { NextRequest } from "next/server";
import { err, json, readJson, serviceOr503, validWallet } from "@/lib/api/http";

export const dynamic = "force-dynamic";

const NONCE_TTL_SECS = Number(process.env.SIWS_NONCE_TTL_SECONDS ?? 600);

export async function POST(req: NextRequest) {
  const [sb, notConfigured] = serviceOr503();
  if (!sb) return notConfigured;
  const body = await readJson(req);
  const walletAddress = validWallet(body.walletAddress);
  if (!walletAddress) return err("walletAddress must be a valid Solana address.", 400);

  const nonce = randomBytes(16).toString("hex");
  const expiresAt = new Date(Date.now() + NONCE_TTL_SECS * 1000).toISOString();
  const { error } = await sb
    .from("auth_nonces")
    .insert({ wallet_address: walletAddress, nonce, expires_at: expiresAt });
  if (error) return err(`Could not issue nonce: ${error.message}`, 500);
  return json({ nonce, walletAddress, expiresAt });
}
