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
import { DEMO_COPY_PRESET } from "@/lib/predict/constants";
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
 * Minimum trade — client/server agreement (see the "Minimum trade (mUSDC)"
 * input in src/app/copy/page.tsx):
 *
 * The minimum is a POSITIVE amount; the smallest allowed is 1 micro-unit
 * (0.000001 mUSDC). 0 is not a valid minimum — there is no "no minimum"
 * mode, the copy engine treats the field as a floor and a 0 floor is
 * meaningless. Client and server enforce the same rule: POST
 * /api/copy/settings rejects minTradeMicro <= 0, and parseServerSettingsRow()
 * below rejects a server row with min_trade_micro <= 0. The input therefore
 * never sends 0: an empty / zero / negative entry is rejected on the page
 * with a message and the previous value is kept.
 *
 * The input itself is a free-typing text state committed on blur (not a
 * value re-derived from micro-units on every keystroke): the old controlled
 * pattern destroyed intermediate typing states — typing "2.5" collapsed to
 * "25" (the "." keystroke re-rendered as "2") and clearing the field snapped
 * it to 0, which the server then refused to save.
 */
export const MIN_TRADE_MICRO_FLOOR = 1;

/** Format micro-units as the decimal string shown in the input. */
export function formatMicroAmount(micro: number): string {
  return String(micro / 1_000_000);
}

/**
 * Parse what the user typed into an amount field (Minimum trade, Max per
 * trade, Max total exposure) into micro-units.
 * Returns null when the text is not a usable positive amount (empty, not a
 * number, zero, negative, or so small it rounds to 0 micro-units) — the
 * caller keeps the previous value and shows a message instead of saving a
 * 0 the server would reject.
 */
export function parseTradeAmountInput(text: string): number | null {
  const value = Number(text.trim());
  if (text.trim() === "" || !Number.isFinite(value) || value <= 0) return null;
  const micro = Math.round(value * 1_000_000);
  return micro >= MIN_TRADE_MICRO_FLOOR ? micro : null;
}

/**
 * Validate a committed minimum trade against the max per trade. Returns an
 * on-page error message, or null when the minimum is allowed.
 */
export function validateMinTradeMicro(
  minTradeMicro: number,
  maxPerTradeMicro: number,
): string | null {
  if (minTradeMicro > maxPerTradeMicro) {
    return `Minimum trade (${formatMicroAmount(minTradeMicro)} mUSDC) is above the max per trade (${formatMicroAmount(maxPerTradeMicro)} mUSDC) — lower the minimum or raise the max.`;
  }
  return null;
}

/**
 * Validate a committed max per trade against the minimum trade. Returns an
 * on-page error message, or null when the maximum is allowed. This is the
 * mirror of validateMinTradeMicro: the server enforces minTradeMicro <=
 * maxPerTradeMicro, so lowering the max below the current minimum is
 * rejected on the page instead of sending a row the server refuses.
 */
export function validateMaxPerTradeMicro(
  maxPerTradeMicro: number,
  minTradeMicro: number,
): string | null {
  if (maxPerTradeMicro < minTradeMicro) {
    return `Max per trade (${formatMicroAmount(maxPerTradeMicro)} mUSDC) is below the minimum trade (${formatMicroAmount(minTradeMicro)} mUSDC) — raise the max or lower the minimum.`;
  }
  return null;
}

/**
 * A stored amount is only usable when it is a positive integer
 * (micro-units) — the same rule POST /api/copy/settings enforces for all
 * three amount fields. A stale 0 saved by the old inputs (clearing a field
 * wrote 0 to localStorage) falls back to the given preset instead of
 * leaving the field stuck at 0.
 */
export function usablePositiveMicro(value: unknown, fallbackMicro: number): number {
  return typeof value === "number" && Number.isInteger(value) && value > 0
    ? value
    : fallbackMicro;
}

/**
 * A stored minimum trade is only usable when it is a positive integer
 * (micro-units) — the same rule POST /api/copy/settings enforces. A stale 0
 * saved by the old input (clearing the field wrote 0 to localStorage) falls
 * back to the preset instead of leaving the field stuck at 0.
 */
export function usableMinTradeMicro(value: unknown): number {
  return usablePositiveMicro(value, DEMO_COPY_PRESET.minTradeMicro);
}

/** Stale-0 self-heal for Max per trade (preset 5 mUSDC). */
export function usableMaxPerTradeMicro(value: unknown): number {
  return usablePositiveMicro(value, DEMO_COPY_PRESET.maxPerTradeMicro);
}

/** Stale-0 self-heal for Max total exposure (preset 25 mUSDC). */
export function usableMaxExposureMicro(value: unknown): number {
  return usablePositiveMicro(value, DEMO_COPY_PRESET.maxExposureMicro);
}

export const COPY_SETTINGS_STORAGE_KEY = "mirror-copy-settings";

/**
 * Read the follower's copy settings from this browser's localStorage,
 * falling back to the demo preset (50% / 5 / 25 / Crypto / manual) when
 * nothing is saved or the saved row is unusable. Same loader the /copy
 * page uses inline — shared so the trader profile can hand the same
 * settings to CopyModal without duplicating the stale-0 self-heal.
 * Pure apart from the localStorage read; safe to call when localStorage
 * is absent (returns the preset).
 */
export function loadLocalCopySettings(): CopySettings {
  try {
    const raw =
      typeof localStorage === "undefined"
        ? null
        : localStorage.getItem(COPY_SETTINGS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<CopySettings>;
      return {
        copyRatioBps: parsed.copyRatioBps ?? DEMO_COPY_PRESET.copyRatioBps,
        // A stale 0 (saved by the old inputs, which wrote 0 when a field
        // was cleared) is not a usable amount — see usable*Micro.
        maxPerTradeMicro: usableMaxPerTradeMicro(parsed.maxPerTradeMicro),
        maxExposureMicro: usableMaxExposureMicro(parsed.maxExposureMicro),
        // A stale 0 (saved by the old input, which wrote 0 when the field
        // was cleared) is not a usable minimum — see usableMinTradeMicro.
        minTradeMicro: usableMinTradeMicro(parsed.minTradeMicro),
        categories: parsed.categories ?? [...DEMO_COPY_PRESET.categories],
        enabled: parsed.enabled ?? true,
      };
    }
  } catch {
    /* fall through to preset */
  }
  return {
    copyRatioBps: DEMO_COPY_PRESET.copyRatioBps,
    maxPerTradeMicro: DEMO_COPY_PRESET.maxPerTradeMicro,
    maxExposureMicro: DEMO_COPY_PRESET.maxExposureMicro,
    minTradeMicro: DEMO_COPY_PRESET.minTradeMicro,
    categories: [...DEMO_COPY_PRESET.categories],
    enabled: true,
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
