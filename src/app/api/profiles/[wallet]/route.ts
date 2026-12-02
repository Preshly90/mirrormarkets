/**
 * GET /api/profiles/[wallet] — public profile + stats + follow counts.
 */
import type { NextRequest } from "next/server";
import { err, json, serviceOr503, validWallet } from "@/lib/api/http";
import { getProfileBundle } from "@/lib/api/profiles";

export const dynamic = "force-dynamic";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ wallet: string }> },
) {
  const [sb, notConfigured] = serviceOr503();
  if (!sb) return notConfigured;
  const { wallet: raw } = await params;
  const wallet = validWallet(raw);
  if (!wallet) return err("wallet must be a valid Solana address.", 400);
  const bundle = await getProfileBundle(sb, wallet);
  if (!bundle.profile) return err("Profile not found for this wallet.", 404);
  return json(bundle);
}
