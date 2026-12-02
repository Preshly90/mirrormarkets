/**
 * Copy-settings server sync — pure helpers shared by the copy page.
 *
 * The POST /api/copy/settings contract (field names, units, validation) lives
 * in src/app/api/copy/settings/route.ts. These helpers build exactly that
 * payload and parse exactly the rows its GET returns, so a drift in either
 * direction is caught by tests/copy-settings-sync.test.ts instead of silently
 * saving nothing. Amounts are raw micro-units (6 dp) throughout.
 */
import { PublicKey } from "@solana/web3.js";
import type { CopySettings } from "./engine";

/** Validate a leader wallet address; returns the normalized base58 or null. */
export function validLeaderAddress(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    return new PublicKey(trimmed).toBase58();
  } catch {
    return null;
  }
}

export interface CopySettingsPayload {
  followerWallet: string;
  leaderWallet: string;
  copyRatioBps: number;
  maxPerTradeMicro: number;
  maxExposureMicro: number;
  minTradeMicro: number;
  categories: string[];
  enabled: boolean;
}

/**
 * Build the POST /api/copy/settings body. Field names must match the route:
 * followerWallet / leaderWallet plus the six settings fields.
 */
export function buildCopySettingsPayload(
  followerWallet: string,
  leaderWallet: string,
  settings: CopySettings,
): CopySettingsPayload {
  return {
    followerWallet,
    leaderWallet,
    copyRatioBps: settings.copyRatioBps,
    maxPerTradeMicro: settings.maxPerTradeMicro,
    maxExposureMicro: settings.maxExposureMicro,
    minTradeMicro: settings.minTradeMicro,
    categories: [...settings.categories],
    enabled: settings.enabled,
  };
}

/**
 * Parse one copy_settings row (snake_case, as returned by GET
 * /api/copy/settings) into CopySettings. Returns null when the row is not a
 * usable settings row — the caller then keeps its local settings instead of
 * overwriting them with garbage or a preset.
 */
export function parseServerSettingsRow(row: unknown): CopySettings | null {
  if (!row || typeof row !== "object") return null;
  const r = row as Record<string, unknown>;
  const copyRatioBps = Number(r.copy_ratio_bps);
  const maxPerTradeMicro = Number(r.max_per_trade_micro);
  const maxExposureMicro = Number(r.max_exposure_micro);
  const minTradeMicro = Number(r.min_trade_micro);
  const categories = Array.isArray(r.categories)
    ? (r.categories as unknown[]).filter((c): c is string => typeof c === "string")
    : [];
  if (
    !Number.isInteger(copyRatioBps) ||
    copyRatioBps < 0 ||
    copyRatioBps > 10_000 ||
    !Number.isInteger(maxPerTradeMicro) ||
    maxPerTradeMicro <= 0 ||
    !Number.isInteger(maxExposureMicro) ||
    maxExposureMicro <= 0 ||
    !Number.isInteger(minTradeMicro) ||
    minTradeMicro <= 0 ||
    minTradeMicro > maxPerTradeMicro ||
    categories.length === 0
  ) {
    return null;
  }
  return {
    copyRatioBps,
    maxPerTradeMicro,
    maxExposureMicro,
    minTradeMicro,
    categories,
    enabled: r.enabled === true,
  };
}
