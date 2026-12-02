/**
 * POST /api/auth/verify — verify a SIWS signature, mark the nonce used,
 * upsert the profile, and return a session JWT.
 * 503 when Supabase is not configured (or the JWT secret is missing).
 */
import type { NextRequest } from "next/server";
import { verifySiwsSignature } from "@/lib/auth/siws";
import { mintSessionJwt, walletUuid } from "@/lib/supabase/server";
import { err, json, readJson, serviceOr503, validWallet } from "@/lib/api/http";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const [sb, notConfigured] = serviceOr503();
  if (!sb) return notConfigured;
  const body = await readJson(req);
  const walletAddress = validWallet(body.walletAddress);
  if (!walletAddress) return err("walletAddress must be a valid Solana address.", 400);
  if (typeof body.nonce !== "string" || !body.nonce) return err("nonce is required.", 400);
  if (typeof body.signature !== "string" || !body.signature) {
    return err("signature (base64) is required.", 400);
  }

  const { data: nonceRow, error: nonceError } = await sb
    .from("auth_nonces")
    .select("*")
    .eq("wallet_address", walletAddress)
    .eq("nonce", body.nonce)
    .eq("used", false)
    .maybeSingle();
  if (nonceError) return err(`Nonce lookup failed: ${nonceError.message}`, 500);
  if (!nonceRow) return err("Nonce not found or already used.", 400);
  if (new Date(nonceRow.expires_at).getTime() < Date.now()) {
    return err("Nonce has expired. Request a fresh one.", 400);
  }
  if (!verifySiwsSignature(walletAddress, body.nonce, body.signature)) {
    return err("Signature does not verify for this wallet and nonce.", 400);
  }

  // Single-use, consumed atomically: the UPDATE only matches a nonce that
  // is still unused and unexpired, so two concurrent verifies of the same
  // nonce cannot both succeed — exactly one UPDATE matches one row. The
  // loser sees zero rows and is rejected below.
  const { data: consumed, error: usedError } = await sb
    .from("auth_nonces")
    .update({ used: true })
    .eq("id", nonceRow.id)
    .eq("used", false)
    .gt("expires_at", new Date().toISOString())
    .select("id")
    .maybeSingle();
  if (usedError) return err(`Could not consume nonce: ${usedError.message}`, 500);
  if (!consumed) return err("Nonce not found or already used.", 400);

  const { error: profileError } = await sb.from("profiles").upsert(
    { id: walletUuid(walletAddress), wallet_address: walletAddress },
    { onConflict: "id" },
  );
  if (profileError) return err(`Could not upsert profile: ${profileError.message}`, 500);

  let token: string;
  try {
    token = mintSessionJwt(walletAddress);
  } catch {
    return err(
      "SUPABASE_JWT_SECRET is not configured on the server, so no session can be minted.",
      503,
    );
  }
  return json({ token, walletAddress, walletId: walletUuid(walletAddress) });
}
