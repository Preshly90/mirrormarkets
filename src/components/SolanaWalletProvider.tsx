/**
 * Solana wallet-adapter providers (Devnet only).
 *
 * Wraps the app in layout.tsx, OUTSIDE the custom WalletProvider, so the
 * burner provider can read adapter state via the adapter's useWallet().
 * Connects Phantom and Solflare explicitly; Backpack (and any other
 * Wallet Standard wallet) is auto-detected by the adapter's
 * useStandardWalletAdapters — @solana/wallet-adapter-wallets@0.19.40 does
 * not export a BackpackWalletAdapter, so there is nothing to construct for
 * it. autoConnect restores a previous session. The endpoint is the same one
 * the shared connection uses (src/lib/solana/connection.ts) — no second URL
 * is hard-coded here.
 *
 * DEVNET ONLY: the connected wallet must be on Devnet. The header shows
 * that note next to the Connect button; nothing in this app ever touches
 * mainnet or real funds.
 */
"use client";

import { useMemo, type ReactNode } from "react";
import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import { WalletModalProvider } from "@solana/wallet-adapter-react-ui";
import { PhantomWalletAdapter, SolflareWalletAdapter } from "@solana/wallet-adapter-wallets";
import { RPC_ENDPOINT } from "@/lib/solana/connection";
import "@solana/wallet-adapter-react-ui/styles.css";

export function SolanaWalletProvider({ children }: { children: ReactNode }) {
  const wallets = useMemo(
    () => [new PhantomWalletAdapter(), new SolflareWalletAdapter()],
    [],
  );

  return (
    <ConnectionProvider endpoint={RPC_ENDPOINT}>
      <WalletProvider wallets={wallets} autoConnect>
        <WalletModalProvider>{children}</WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>
  );
}
