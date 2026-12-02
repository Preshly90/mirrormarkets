"use client";

import { useState } from "react";
import { useWallet as useAdapterWallet } from "@solana/wallet-adapter-react";
import { useWalletModal } from "@solana/wallet-adapter-react-ui";
import { useWalletConnectError } from "@/components/SolanaWalletProvider";
import {
  notInstalledMessage,
  shouldShowNotInstalledNotice,
} from "@/lib/wallet/connect-notice";

/**
 * WalletConnectNotice — the on-page "wallet not installed" state.
 *
 * Shows in the header when a wallet is selected but not installed in
 * this browser (derived from adapter state the moment the modal closes
 * on a pick, so the failure is never silent), or when a connect attempt
 * fails (via the adapter onError in SolanaWalletProvider). Either way it
 * names the wallet and offers "Choose another wallet", which reopens the
 * modal — the escape hatch the old button-hijack behaviour removed.
 * Dismissing hides it for that wallet until a different one is picked;
 * a fresh connect failure shows it again.
 */
export function WalletConnectNotice() {
  const { wallet, connected, connecting } = useAdapterWallet();
  const { setVisible } = useWalletModal();
  const { notice: errorNotice, clearNotice } = useWalletConnectError();
  const [dismissedFor, setDismissedFor] = useState<string | null>(null);

  const walletName = wallet?.adapter.name ?? null;
  const derived = shouldShowNotInstalledNotice({
    walletName,
    readyState: wallet?.readyState ?? null,
    connected,
    connecting,
    dismissedFor,
  });
  const shown =
    errorNotice ??
    (derived && walletName
      ? { walletName, kind: "not-installed" as const, message: notInstalledMessage(walletName) }
      : null);
  if (!shown) return null;

  const dismiss = () => {
    clearNotice();
    setDismissedFor(shown.walletName);
  };

  return (
    <div
      role="status"
      className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-sm text-amber-200"
    >
      <span className="min-w-0 flex-1">{shown.message}</span>
      <button
        type="button"
        onClick={() => setVisible(true)}
        className="shrink-0 rounded-lg border border-amber-400/40 px-2 py-1 text-xs font-medium text-amber-100 hover:bg-amber-400/20"
      >
        Choose another wallet
      </button>
      <button
        type="button"
        onClick={dismiss}
        aria-label="Dismiss"
        className="shrink-0 rounded px-1.5 py-0.5 text-amber-200 hover:text-amber-100"
      >
        ×
      </button>
    </div>
  );
}
