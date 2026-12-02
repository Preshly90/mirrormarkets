import { WalletNotReadyError, WalletReadyState } from "@solana/wallet-adapter-base";

/**
 * In-app "wallet not installed" notices — pure logic, no React.
 *
 * Why this exists: the wallet-adapter library's default error path for a
 * selected-but-not-installed wallet is `window.open(adapter.url)` — the
 * header button silently becomes a link to the wallet's download site and
 * the modal can no longer be reached from it. The app passes its own
 * `onError` to the adapter's WalletProvider, which suppresses that
 * default, and surfaces the failure here instead.
 */

export type ConnectNoticeKind = "not-installed" | "failed";

export interface ConnectNotice {
  walletName: string | null;
  kind: ConnectNoticeKind;
  message: string;
}

export function notInstalledMessage(walletName: string): string {
  return `${walletName} isn't installed in this browser. Install it, or choose another wallet.`;
}

/**
 * Map a WalletProvider `onError` into the notice shown in the header.
 * A WalletNotReadyError means the selected wallet is not installed;
 * anything else is reported with its message.
 */
export function describeConnectError(error: unknown, walletName: string | null): ConnectNotice {
  if (error instanceof WalletNotReadyError) {
    return {
      walletName,
      kind: "not-installed",
      message: walletName
        ? notInstalledMessage(walletName)
        : "That wallet isn't installed in this browser. Install it, or choose another wallet.",
    };
  }
  const detail = error instanceof Error ? error.message : String(error);
  return {
    walletName,
    kind: "failed",
    message: walletName ? `Couldn't connect to ${walletName}: ${detail}` : `Couldn't connect: ${detail}`,
  };
}

/**
 * Should the "not installed" notice show for the currently selected
 * wallet? True only when a wallet is selected, not connected/connecting,
 * and the adapter reports it as NotDetected. `dismissedFor` is the wallet
 * name the user already dismissed the notice for — dismissing hides it
 * until a different wallet is selected.
 */
export function shouldShowNotInstalledNotice(args: {
  walletName: string | null;
  readyState: WalletReadyState | null;
  connected: boolean;
  connecting: boolean;
  dismissedFor: string | null;
}): boolean {
  const { walletName, readyState, connected, connecting, dismissedFor } = args;
  if (!walletName || connected || connecting) return false;
  if (readyState !== WalletReadyState.NotDetected) return false;
  if (dismissedFor === walletName) return false;
  return true;
}
