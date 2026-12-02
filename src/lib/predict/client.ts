/**
 * PmAmmClient factories. The client overrides the bundled IDL address with
 * our programId once, so the same package works against any deployment —
 * we always pass the DEVNET program id + mUSDC mint.
 */
import type { AnchorProvider } from "@anchor-lang/core";
import { Connection } from "@solana/web3.js";
import { PmAmmClient } from "@pm-amm/sdk";
import { MUSDC_MINT, PROGRAM_ID } from "./constants";

/** Read-only client: quotes, market reads, PDA helpers. No signing. */
export function getReadOnlyClient(connection: Connection): PmAmmClient {
  return PmAmmClient.readOnly(connection, PROGRAM_ID, MUSDC_MINT);
}

/** Signing client: build the AnchorProvider from the wallet adapter or a
 *  burner keypair, then use `client.send.*` / `client.flows.*`. */
export function getSigningClient(provider: AnchorProvider): PmAmmClient {
  return PmAmmClient.fromProvider(provider, PROGRAM_ID, MUSDC_MINT);
}
