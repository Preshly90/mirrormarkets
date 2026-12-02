/**
 * Pure wallet-mode resolution for MirrorMarkets.
 *
 * The app has two signer modes:
 * - "burner": the local demo/burner keypair from localStorage (default).
 * - "external": a wallet connected through the Solana Wallet Adapter
 *   (Phantom / Solflare / Backpack). Devnet only.
 *
 * These helpers are pure (no React, no network) so they are unit-testable
 * without a real wallet extension. The WalletProvider uses them to decide
 * which signer is active.
 */
import type { WalletContextState } from "@solana/wallet-adapter-react";
import type { PublicKey, Transaction, VersionedTransaction } from "@solana/web3.js";
import type { DemoWalletIdentity } from "./demo-wallets";

/**
 * The signer interface AnchorProvider needs. Defined structurally here
 * because @anchor-lang/core's package index re-exports the NodeWallet class
 * as `Wallet` (which requires a `payer` keypair) — the provider's own
 * `Wallet` interface only requires these three members.
 */
export interface AnchorCompatibleWallet {
  publicKey: PublicKey;
  signTransaction<T extends Transaction | VersionedTransaction>(tx: T): Promise<T>;
  signAllTransactions<T extends Transaction | VersionedTransaction>(txs: T[]): Promise<T[]>;
}

export type ActiveWalletMode = "external" | "burner";

export interface ResolveActiveWalletInput {
  adapterConnected: boolean;
  adapterPublicKey: PublicKey | null;
  adapterWalletName?: string | null;
  burnerIdentity: DemoWalletIdentity;
}

export interface ResolvedActiveWallet {
  mode: ActiveWalletMode;
  /** The identity the UI shows. In external mode this is a synthetic
   *  identity — its storageKey is intentionally empty and must NEVER be
   *  passed to loadOrCreateBurner (there is no burner key to load). */
  identity: DemoWalletIdentity;
  /** The adapter public key in external mode; null in burner mode (the
   *  burner keypair resolves its own public key). */
  publicKey: PublicKey | null;
}

/** Synthetic identity shown while an adapter wallet is the active signer. */
export function externalIdentity(adapterWalletName: string | null): DemoWalletIdentity {
  return {
    id: "external",
    label: adapterWalletName
      ? `Connected wallet (${adapterWalletName})`
      : "Connected wallet",
    role: "Your connected Devnet wallet",
    storageKey: "",
  };
}

/**
 * The adapter wallet wins whenever it is connected AND reports a public
 * key. A connected adapter with no public key yet (mid-handshake) still
 * resolves to the burner — the provider flips to external once the key
 * arrives.
 */
export function resolveActiveWallet(input: ResolveActiveWalletInput): ResolvedActiveWallet {
  const {
    adapterConnected,
    adapterPublicKey,
    adapterWalletName = null,
    burnerIdentity,
  } = input;
  if (adapterConnected && adapterPublicKey) {
    return {
      mode: "external",
      identity: externalIdentity(adapterWalletName),
      publicKey: adapterPublicKey,
    };
  }
  return { mode: "burner", identity: burnerIdentity, publicKey: null };
}

export type SignMessageTarget = "adapter" | "burner" | "unsupported";

/**
 * Where signMessage (e.g. SIWS) should be routed. External wallets sign
 * through the adapter — but not every adapter wallet implements
 * signMessage, in which case the caller must surface a friendly error
 * instead of silently falling back to the burner keypair (that would sign
 * a SIWS message for the wrong wallet).
 */
export function resolveSignMessageTarget(input: {
  isExternal: boolean;
  adapterSupportsSignMessage: boolean;
}): SignMessageTarget {
  if (!input.isExternal) return "burner";
  return input.adapterSupportsSignMessage ? "adapter" : "unsupported";
}

/**
 * Build the Anchor Wallet interface from an adapter context state, or null
 * when the adapter cannot sign (not connected, or the connected wallet
 * exposes no signTransaction/signAllTransactions). Anchor's Wallet type
 * requires both methods non-optional; the adapter context types them as
 * optional, so this shim is the type-safe bridge.
 */
export function adapterWalletToAnchorWallet(
  adapter: Pick<
    WalletContextState,
    "publicKey" | "signTransaction" | "signAllTransactions"
  >,
): AnchorCompatibleWallet | null {
  const { publicKey, signTransaction, signAllTransactions } = adapter;
  if (!publicKey || !signTransaction || !signAllTransactions) return null;
  return { publicKey, signTransaction, signAllTransactions };
}
