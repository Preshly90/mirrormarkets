/** Shared profile read model for /api/profiles (single + list). */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/types";
import { walletUuid } from "@/lib/supabase/server";

export interface ProfileBundle {
  profile: Database["public"]["Tables"]["profiles"]["Row"] | null;
  stats: Database["public"]["Tables"]["user_stats"]["Row"] | null;
  followersCount: number;
  followingCount: number;
}

export async function getProfileBundle(
  sb: SupabaseClient<Database>,
  walletAddress: string,
): Promise<ProfileBundle> {
  const id = walletUuid(walletAddress);
  const [profileRes, statsRes, followersRes, followingRes] = await Promise.all([
    sb.from("profiles").select("*").eq("id", id).maybeSingle(),
    sb.from("user_stats").select("*").eq("wallet_id", id).maybeSingle(),
    sb.from("follows").select("id", { count: "exact", head: true }).eq("following_id", id),
    sb.from("follows").select("id", { count: "exact", head: true }).eq("follower_id", id),
  ]);
  return {
    profile: profileRes.data ?? null,
    stats: statsRes.data ?? null,
    followersCount: followersRes.count ?? 0,
    followingCount: followingRes.count ?? 0,
  };
}

/** Ensure a minimal profile row exists for a wallet (service-role upsert). */
export async function ensureProfile(
  sb: SupabaseClient<Database>,
  walletAddress: string,
): Promise<void> {
  await sb.from("profiles").upsert(
    { id: walletUuid(walletAddress), wallet_address: walletAddress },
    { onConflict: "id" },
  );
}
