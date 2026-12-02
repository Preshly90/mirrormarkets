/**
 * GET /api/profiles?wallet=... — public profile + stats + follow counts.
 * PATCH /api/profiles — edit your own profile (SIWS session required; the
 * wallet in the JWT must match the profile being edited).
 */
import type { NextRequest } from "next/server";
import { walletUuid } from "@/lib/supabase/server";
import {
  err,
  json,
  readJson,
  requireSession,
  serviceOr503,
  validWallet,
} from "@/lib/api/http";
import { getProfileBundle } from "@/lib/api/profiles";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const [sb, notConfigured] = serviceOr503();
  if (!sb) return notConfigured;
  const wallet = validWallet(req.nextUrl.searchParams.get("wallet"));
  if (!wallet) return err("Query param ?wallet=<solana address> is required.", 400);
  const bundle = await getProfileBundle(sb, wallet);
  if (!bundle.profile) return err("Profile not found for this wallet.", 404);
  return json(bundle);
}

const USERNAME_RE = /^[a-zA-Z0-9_]{3,30}$/;

export async function PATCH(req: NextRequest) {
  const [session, unauthorized] = requireSession(req);
  if (!session) return unauthorized;
  const [sb, notConfigured] = serviceOr503();
  if (!sb) return notConfigured;
  const body = await readJson(req);
  const walletAddress = validWallet(body.walletAddress);
  if (!walletAddress) return err("walletAddress must be a valid Solana address.", 400);
  if (walletAddress !== session.walletAddress) {
    return err("The session wallet does not match the profile being edited.", 403);
  }
  const updates: Record<string, string | null> = {};
  if (body.username !== undefined) {
    if (typeof body.username !== "string" || !USERNAME_RE.test(body.username)) {
      return err("username must be 3–30 characters: letters, digits, underscore.", 400);
    }
    updates.username = body.username;
  }
  if (body.displayName !== undefined) {
    if (typeof body.displayName !== "string" || body.displayName.length > 80) {
      return err("displayName must be a string of at most 80 characters.", 400);
    }
    updates.display_name = body.displayName;
  }
  if (body.bio !== undefined) {
    if (typeof body.bio !== "string" || body.bio.length > 280) {
      return err("bio must be at most 280 characters.", 400);
    }
    updates.bio = body.bio;
  }
  if (body.avatarUrl !== undefined) {
    if (typeof body.avatarUrl !== "string" || body.avatarUrl.length > 500) {
      return err("avatarUrl must be a string of at most 500 characters.", 400);
    }
    updates.avatar_url = body.avatarUrl;
  }
  if (Object.keys(updates).length === 0) return err("Nothing to update.", 400);

  const { data, error } = await sb
    .from("profiles")
    .upsert(
      { id: walletUuid(walletAddress), wallet_address: walletAddress, ...updates },
      { onConflict: "id" },
    )
    .select()
    .single();
  if (error) {
    if (error.code === "23505") return err("That username is already taken.", 409);
    return err(`Could not update profile: ${error.message}`, 500);
  }
  return json({ profile: data });
}
