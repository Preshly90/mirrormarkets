/**
 * Connect button for the header (client boundary).
 *
 * The wallet-adapter UI package calls React.createContext at module scope,
 * which does not exist under the React Server Components runtime — so the
 * WalletMultiButton import must live behind a "use client" file, never
 * directly in the (server) root layout. This tiny wrapper is that boundary.
 */
"use client";

import { WalletMultiButton } from "@solana/wallet-adapter-react-ui";

export function ConnectWalletButton() {
  return <WalletMultiButton />;
}
