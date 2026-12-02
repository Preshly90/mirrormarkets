/** Formatting helpers. All money is mUSDC unless stated otherwise. */
import { toHuman, type HumanUsdc, type MicroUsdc } from "@/lib/predict/units";

/** 5_000_000 micro -> "5.00 mUSDC". */
export function formatMusdc(micro: MicroUsdc | number): string {
  return `${toHuman(micro).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} mUSDC`;
}

/** Human amount -> "5.00 mUSDC". */
export function formatHumanUsdc(h: HumanUsdc | number): string {
  return `${Number(h).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} mUSDC`;
}

/** 0.512 -> "51.2%". */
export function formatPrice(price: number): string {
  return `${(price * 100).toFixed(1)}%`;
}

/** Seconds left -> "2h 14m" / "3d 4h" / "45s". */
export function formatTimeLeft(secondsLeft: number): string {
  if (secondsLeft <= 0) return "Expired";
  const d = Math.floor(secondsLeft / 86400);
  const h = Math.floor((secondsLeft % 86400) / 3600);
  const m = Math.floor((secondsLeft % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m`;
  return `${secondsLeft}s`;
}

/** Shorten a base58 address: 5HKene…g9Hcd. */
export function shortAddress(address: string, chars = 6): string {
  if (address.length <= chars * 2 + 1) return address;
  return `${address.slice(0, chars)}…${address.slice(-chars)}`;
}

/** Shorten a tx signature for display. */
export function shortSignature(signature: string): string {
  return shortAddress(signature, 8);
}
