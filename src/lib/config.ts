/**
 * Environment + startup guards.
 * - Devnet-only: the app refuses to run against any other cluster, and refuses
 *   a mainnet mint value outright (blocklist).
 * - Supabase is optional at runtime: social features degrade gracefully when
 *   the project is not configured yet (see supabaseConfigured()).
 */
import { CLUSTER } from "./predict/constants";

/** Mainnet USDC mint — blocklisted. It must never be configured or used. */
const MAINNET_USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

export function assertDevnetConfig(): void {
  const cluster = process.env.NEXT_PUBLIC_SOLANA_CLUSTER || CLUSTER;
  if (cluster !== "devnet") {
    throw new Error(
      `MirrorMarkets is devnet-only. Refusing to run with cluster=${cluster}.`,
    );
  }
  const mint = process.env.NEXT_PUBLIC_MUSDC_MINT;
  if (mint && mint === MAINNET_USDC_MINT) {
    throw new Error("Refusing to run: mainnet USDC mint is blocklisted.");
  }
}

/** True when Supabase credentials are present (browser-safe check). */
export function supabaseConfigured(): boolean {
  return Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  );
}

/** True on the server when the service-role key is present. */
export function supabaseServerConfigured(): boolean {
  return supabaseConfigured() && Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY);
}
