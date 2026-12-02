/**
 * Solana wallet-adapter providers (Devnet only).
 *
 * Wraps the app in layout.tsx, OUTSIDE the custom WalletProvider, so the
 * burner provider can read adapter state via the adapter's useWallet().
 * Phantom, Solflare and Backpack are registered explicitly (see
 * src/lib/wallet/adapter-wallets.ts — Backpack is not in the wallets
 * bundle, so it comes from the standalone package); any other Wallet
 * Standard wallet is auto-detected. autoConnect restores a previous
 * session. The endpoint is the same one the shared connection uses
 * (src/lib/solana/connection.ts) — no second URL is hard-coded here.
 *
 * onError: the adapter library's default for a selected-but-not-installed
 * wallet is `window.open(adapter.url)` — the header button silently
 * becomes a link to the wallet's download site and the modal can no
 * longer be reached from it. Passing onError suppresses that default;
 * the failure is surfaced as an in-app notice instead (see
 * WalletConnectNotice, fed by the context below).
 *
 * DEVNET ONLY: the connected wallet must be on Devnet. The header shows
 * that note next to the Connect button; nothing in this app ever touches
 * mainnet or real funds.
 */
"use client";

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import { WalletModalProvider } from "@solana/wallet-adapter-react-ui";
import type { Adapter } from "@solana/wallet-adapter-base";
import { RPC_ENDPOINT } from "@/lib/solana/connection";
import { createAdapterWallets } from "@/lib/wallet/adapter-wallets";
import {
  describeConnectError,
  type ConnectNotice,
} from "@/lib/wallet/connect-notice";
import "@solana/wallet-adapter-react-ui/styles.css";

/** In-app connect-failure notice, set by the adapter onError above. */
interface WalletConnectErrorState {
  notice: ConnectNotice | null;
  clearNotice: () => void;
}

const WalletConnectErrorContext = createContext<WalletConnectErrorState | null>(null);

export function useWalletConnectError(): WalletConnectErrorState {
  const ctx = useContext(WalletConnectErrorContext);
  if (!ctx) throw new Error("useWalletConnectError must be used inside <SolanaWalletProvider>");
  return ctx;
}

export function SolanaWalletProvider({ children }: { children: ReactNode }) {
  const wallets = useMemo(() => createAdapterWallets(), []);
  const [notice, setNotice] = useState<ConnectNotice | null>(null);
  const clearNotice = useCallback(() => setNotice(null), []);
  const handleWalletError = useCallback((error: Error, adapter?: Adapter) => {
    // No window.open here by design — see the file comment.
    setNotice(describeConnectError(error, adapter?.name ?? null));
  }, []);
  const errorState = useMemo(
    () => ({ notice, clearNotice }),
    [notice, clearNotice],
  );

  return (
    <ConnectionProvider endpoint={RPC_ENDPOINT}>
      <WalletProvider wallets={wallets} autoConnect onError={handleWalletError}>
        <WalletModalProvider>
          <WalletConnectErrorContext.Provider value={errorState}>
            {children}
          </WalletConnectErrorContext.Provider>
        </WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>
  );
}
