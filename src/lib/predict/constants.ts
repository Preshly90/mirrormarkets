/**
 * Devnet-only constants for MirrorMarkets.
 *
 * Single source of truth: the official burner kit's DEVNET object. We re-export
 * it here so the rest of the app never hard-codes a program id or mint.
 *
 * DEVNET ONLY. The mainnet USDC mint must never appear in this codebase as a
 * usable value — config.ts refuses to start if it is ever configured.
 */
import { DEVNET } from "./burner";

export const CLUSTER = "devnet" as const;
export const RPC_URL =
  process.env.NEXT_PUBLIC_SOLANA_RPC_URL || DEVNET.rpc;
export const PROGRAM_ID = DEVNET.programId;
export const MUSDC_MINT = DEVNET.usdcMint;
export const FAUCET_URL = DEVNET.faucetUrl;
export const MUSDC_DECIMALS = 6;

/** Reference app (for judges to compare) and explorer base. */
export const REFERENCE_APP_URL = "https://pm-amm-devnet.vercel.app";
export const SOLSCAN_CLUSTER = "devnet";

/** Polling: never faster than 15s; paused when the tab is hidden (see useMarkets). */
export const MARKET_POLL_MS = 15_000;

/** Copy-trading demo preset (canonical spec). */
export const DEMO_COPY_PRESET = {
  copyRatioBps: 5000, // 50%
  maxPerTradeMicro: 5_000_000, // 5 mUSDC
  maxExposureMicro: 25_000_000, // 25 mUSDC
  minTradeMicro: 100_000, // 0.1 mUSDC
  categories: ["Crypto"],
  manualApproval: true,
} as const;
