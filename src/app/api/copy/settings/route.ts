/**
 * GET /api/copy/settings — read copy settings for the SESSION wallet.
 * POST /api/copy/settings — upsert a follower's settings for a leader.
 * Session required on both; the follower is always the session wallet —
 * a caller can read only their own settings, never another wallet's.
 * ?leader= optionally narrows to one leader, still scoped to the session
 * follower (there is no public view of a leader's settings: the ratio,
 * caps and categories are the follower's private configuration). A
 * ?follower= param naming a different wallet is a cross-wallet read and
 * is rejected with 403. Defaults are the demo preset (50% / 5 mUSDC max
 * per trade / 25 mUSDC max exposure / 0.1 mUSDC min / Crypto / manual
 * approval).
 */
import type { NextRequest } from "next/server";
import { DEMO_COPY_PRESET } from "@/lib/predict/constants";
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

export async function GET(req: NextRequest) {
  const [session, unauthorized] = requireSession(req);
  if (!session) return unauthorized;
  const [sb, notConfigured] = serviceOr503();
  if (!sb) return notConfigured;
  // Identity comes from the session, never from the query string. A
  // ?follower= that names another wallet is a cross-wallet read (403);
  // one that names the session wallet (or no ?follower= at all) reads the
  // caller's own settings. ?leader= only narrows within those own rows.
  const followerParam = validWallet(req.nextUrl.searchParams.get("follower"));
  if (followerParam && followerParam !== session.walletAddress) {
    return err("You can only read your own copy settings.", 403);
  }
  const leader = validWallet(req.nextUrl.searchParams.get("leader"));
  // Explicit column list: the internal row id and the deterministic
  // follower_id / leader_id UUIDs are not part of the client contract and
  // are not returned.
  let query = sb
    .from("copy_settings")
    .select(
      "follower_wallet, leader_wallet, copy_ratio_bps, max_per_trade_micro, max_exposure_micro, min_trade_micro, categories, enabled, created_at, updated_at",
    )
    .eq("follower_id", walletUuid(session.walletAddress));
  if (leader) query = query.eq("leader_id", walletUuid(leader));
  const { data, error } = await query.order("updated_at", { ascending: false });
  if (error) return err(`Could not read copy settings: ${error.message}`, 500);
  return json({ settings: data ?? [] });
}

export async function POST(req: NextRequest) {
  const [session, unauthorized] = requireSession(req);
  if (!session) return unauthorized;
  const [sb, notConfigured] = serviceOr503();
  if (!sb) return notConfigured;
  const body = await readJson(req);
  const followerWallet = validWallet(body.followerWallet);
  const leaderWallet = validWallet(body.leaderWallet);
  if (!followerWallet || !leaderWallet) {
    return err("followerWallet and leaderWallet must be valid Solana addresses.", 400);
  }
  if (followerWallet !== session.walletAddress) {
    return err("The follower must be the session wallet.", 403);
  }
  if (followerWallet === leaderWallet) return err("You cannot copy yourself.", 400);

  const copyRatioBps =
    body.copyRatioBps === undefined ? DEMO_COPY_PRESET.copyRatioBps : Number(body.copyRatioBps);
  const maxPerTradeMicro =
    body.maxPerTradeMicro === undefined
      ? DEMO_COPY_PRESET.maxPerTradeMicro
      : Number(body.maxPerTradeMicro);
  const maxExposureMicro =
    body.maxExposureMicro === undefined
      ? DEMO_COPY_PRESET.maxExposureMicro
      : Number(body.maxExposureMicro);
  const minTradeMicro =
    body.minTradeMicro === undefined ? DEMO_COPY_PRESET.minTradeMicro : Number(body.minTradeMicro);
  const categories =
    body.categories === undefined
      ? [...DEMO_COPY_PRESET.categories]
      : Array.isArray(body.categories)
        ? body.categories.filter((c): c is string => typeof c === "string")
        : null;
  const enabled = body.enabled === undefined ? true : body.enabled === true;

  if (!Number.isInteger(copyRatioBps) || copyRatioBps < 0 || copyRatioBps > 10_000) {
    return err("copyRatioBps must be an integer between 0 and 10000.", 400);
  }
  // Amounts must be positive integers (micro-units). This is the same rule
  // the copy page's Minimum trade input enforces — 0 is not a valid
  // minimum (smallest allowed is 1 micro-unit = 0.000001 mUSDC), so the
  // client never sends 0 and this rule is never hit by a normal save.
  for (const [label, v] of [
    ["maxPerTradeMicro", maxPerTradeMicro],
    ["maxExposureMicro", maxExposureMicro],
    ["minTradeMicro", minTradeMicro],
  ] as const) {
    if (!Number.isInteger(v) || v <= 0) return err(`${label} must be a positive integer (micro-units).`, 400);
  }
  if (minTradeMicro > maxPerTradeMicro) {
    return err("minTradeMicro must not exceed maxPerTradeMicro.", 400);
  }
  if (!categories || categories.length === 0) {
    return err("categories must be a non-empty array of category names.", 400);
  }

  await ensureProfile(sb, followerWallet);
  await ensureProfile(sb, leaderWallet);

  const { data, error } = await sb
    .from("copy_settings")
    .upsert(
      {
        follower_id: walletUuid(followerWallet),
        leader_id: walletUuid(leaderWallet),
        follower_wallet: followerWallet,
        leader_wallet: leaderWallet,
        copy_ratio_bps: copyRatioBps,
        max_per_trade_micro: maxPerTradeMicro,
        max_exposure_micro: maxExposureMicro,
        min_trade_micro: minTradeMicro,
        categories,
        enabled,
      },
      { onConflict: "follower_id,leader_id" },
    )
    .select()
    .single();
  if (error) return err(`Could not save copy settings: ${error.message}`, 500);
  return json({ settings: data });
}
