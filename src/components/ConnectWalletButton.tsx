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
 *
 * Modal-trap guard: when the selected wallet is not installed in this
 * browser, BaseWalletMultiButton sits in its "has-wallet" state, where a
 * click retries connect() — which the adapter answers with
 * WalletNotReadyError. Render the same green button instead, but one
 * that reopens the wallet modal, so the header button can never turn
 * into a link away from the app. The "not installed" notice itself is
 * WalletConnectNotice (rendered in the header by layout.tsx).
 */
"use client";

import { WalletReadyState } from "@solana/wallet-adapter-base";
import { useWallet as useAdapterWallet } from "@solana/wallet-adapter-react";
import {
  BaseWalletMultiButton,
  WalletIcon,
  useWalletModal,
} from "@solana/wallet-adapter-react-ui";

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
  const { wallet, connected } = useAdapterWallet();
  const { setVisible } = useWalletModal();

  if (wallet && !connected && wallet.readyState === WalletReadyState.NotDetected) {
    return (
      <button
        type="button"
        onClick={() => setVisible(true)}
        className="wallet-adapter-button wallet-adapter-button-trigger"
      >
        <i className="wallet-adapter-button-start-icon">
          <WalletIcon wallet={wallet} />
        </i>
        Connect Wallet
      </button>
    );
  }

  return <BaseWalletMultiButton labels={LABELS} />;
}
