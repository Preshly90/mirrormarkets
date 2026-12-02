/**
 * Connect button for the header (client boundary).
 *
 * The wallet-adapter UI package calls React.createContext at module scope,
 * which does not exist under the React Server Components runtime — so the
 * button import must live behind a "use client" file, never directly in
 * the (server) root layout. This tiny wrapper is that boundary.
 *
 * Uses BaseWalletMultiButton (not WalletMultiButton) because the latter
 * hard-codes its labels — 'no-wallet': 'Select Wallet' — and overwrites
 * any labels prop passed in. The Base version takes the same labels and
 * keeps every behaviour (modal trigger, connected address display,
 * copy-address / change-wallet / disconnect dropdown); only the
 * disconnected-state labels are overridden to "Connect Wallet".
 */
"use client";

import { BaseWalletMultiButton } from "@solana/wallet-adapter-react-ui";

const LABELS = {
  "change-wallet": "Change wallet",
  connecting: "Connecting ...",
  "copy-address": "Copy address",
  copied: "Copied",
  disconnect: "Disconnect",
  "has-wallet": "Connect Wallet",
  "no-wallet": "Connect Wallet",
};

export function ConnectWalletButton() {
  return <BaseWalletMultiButton labels={LABELS} />;
}
