/**
 * POST /api/follows — follow a wallet. DELETE /api/follows — unfollow.
 * Session required; the follower must be the session wallet; self-follow is
 * rejected; a duplicate follow returns the existing row (idempotent).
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
import { ensureProfile } from "@/lib/api/profiles";

export const dynamic = "force-dynamic";

async function parsePair(req: NextRequest) {
  const body = await readJson(req);
  return {
    followerWallet: validWallet(body.followerWallet),
    followingWallet: validWallet(body.followingWallet),
  };
}

export async function POST(req: NextRequest) {
  const [session, unauthorized] = requireSession(req);
  if (!session) return unauthorized;
  const [sb, notConfigured] = serviceOr503();
  if (!sb) return notConfigured;
  const { followerWallet, followingWallet } = await parsePair(req);
  if (!followerWallet || !followingWallet) {
    return err("followerWallet and followingWallet must be valid Solana addresses.", 400);
  }
  if (followerWallet !== session.walletAddress) {
    return err("The follower must be the session wallet.", 403);
  }
  if (followerWallet === followingWallet) return err("You cannot follow yourself.", 400);

  await ensureProfile(sb, followerWallet);
  await ensureProfile(sb, followingWallet);

  const followerId = walletUuid(followerWallet);
  const followingId = walletUuid(followingWallet);
  const { data: existing } = await sb
    .from("follows")
    .select("*")
    .eq("follower_id", followerId)
    .eq("following_id", followingId)
    .maybeSingle();
  if (existing) return json({ follow: existing, created: false });

  const { data, error } = await sb
    .from("follows")
    .insert({
      follower_id: followerId,
      following_id: followingId,
      follower_wallet: followerWallet,
      following_wallet: followingWallet,
    })
    .select()
    .single();
  if (error) {
    if (error.code === "23505") {
      const { data: raced } = await sb
        .from("follows")
        .select("*")
        .eq("follower_id", followerId)
        .eq("following_id", followingId)
        .maybeSingle();
      if (raced) return json({ follow: raced, created: false });
    }
    return err(`Could not follow: ${error.message}`, 500);
  }
  return json({ follow: data, created: true }, 201);
}

export async function DELETE(req: NextRequest) {
  const [session, unauthorized] = requireSession(req);
  if (!session) return unauthorized;
  const [sb, notConfigured] = serviceOr503();
  if (!sb) return notConfigured;
  const { followerWallet, followingWallet } = await parsePair(req);
  if (!followerWallet || !followingWallet) {
    return err("followerWallet and followingWallet must be valid Solana addresses.", 400);
  }
  if (followerWallet !== session.walletAddress) {
    return err("The follower must be the session wallet.", 403);
  }
  const { error, count } = await sb
    .from("follows")
    .delete({ count: "exact" })
    .eq("follower_id", walletUuid(followerWallet))
    .eq("following_id", walletUuid(followingWallet));
  if (error) return err(`Could not unfollow: ${error.message}`, 500);
  return json({ deleted: (count ?? 0) > 0 });
}
