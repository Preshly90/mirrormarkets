/**
 * Unit boundary for PREDICT amounts — HARD CONSTRAINT #1.
 *
 * PREDICT's swap interface uses RAW six-decimal micro-units for
 * `send.swap` / `send.redeemPair`, while every other `send.*` call takes
 * HUMAN units, and `ix.*` builders always take raw units. Mixing them up
 * is a 1,000,000x error, so the two are distinct branded types and every
 * conversion goes through this one module. No other file may multiply or
 * divide by 1e6.
 *
 *   HumanUsdc — what the user types and sees ("5" = 5 mUSDC).
 *   MicroUsdc — what `send.swap` receives (5_000_000 = 5 mUSDC).
 */
export const MICRO_PER_USDC = 1_000_000;

declare const microBrand: unique symbol;
declare const humanBrand: unique symbol;

/** Raw 6-dp units. Only `send.swap` / `send.redeemPair` / `ix.*` take these. */
export type MicroUsdc = number & { readonly [microBrand]: "MicroUsdc" };
/** Human units. Every other `send.*` call takes these. */
export type HumanUsdc = number & { readonly [humanBrand]: "HumanUsdc" };

function assertFinite(n: number, label: string): void {
  if (!Number.isFinite(n)) throw new Error(`Invalid amount (${label}): ${n}`);
}

/** Wrap a raw integer as MicroUsdc. Rejects fractional / unsafe values. */
export function micro(n: number): MicroUsdc {
  assertFinite(n, "micro");
  if (!Number.isInteger(n)) throw new Error(`MicroUsdc must be an integer, got ${n}`);
  return n as MicroUsdc;
}

/** Wrap a human amount as HumanUsdc. */
export function human(n: number): HumanUsdc {
  assertFinite(n, "human");
  if (n < 0) throw new Error(`HumanUsdc must be >= 0, got ${n}`);
  return n as HumanUsdc;
}

/** Human → raw micro-units (rounds down to whole micro-units). */
export function toMicro(h: HumanUsdc | number): MicroUsdc {
  assertFinite(h, "toMicro");
  return Math.floor(h * MICRO_PER_USDC) as MicroUsdc;
}

/** Raw micro-units → human. */
export function toHuman(m: MicroUsdc | number): HumanUsdc {
  assertFinite(m, "toHuman");
  return (m / MICRO_PER_USDC) as HumanUsdc;
}

/** Swap direction helper: the 6 directions the SDK accepts. */
export type SwapDirection =
  | "usdcToYes"
  | "usdcToNo"
  | "yesToUsdc"
  | "noToUsdc"
  | "yesToNo"
  | "noToYes";

/** "usdcToYes" when buying YES with mUSDC, "usdcToNo" when buying NO. */
export function buyDirection(side: "yes" | "no"): "usdcToYes" | "usdcToNo" {
  return side === "yes" ? "usdcToYes" : "usdcToNo";
}
