import { describe, expect, it } from "vitest";
import { WalletNotReadyError, WalletReadyState } from "@solana/wallet-adapter-base";
import { createAdapterWallets } from "@/lib/wallet/adapter-wallets";
import {
  describeConnectError,
  notInstalledMessage,
  shouldShowNotInstalledNotice,
} from "@/lib/wallet/connect-notice";

// Wallet-connect fix: Backpack in the modal list, and a selected-but-not
// installed wallet shows an on-page notice instead of the adapter
// library's default `window.open(adapter.url)` redirect. No wallet
// extension is needed for any of these — the adapter list and the notice
// logic are pure.

describe("createAdapterWallets", () => {
  it("registers Phantom, Solflare and Backpack", () => {
    expect(createAdapterWallets().map((a) => a.name)).toEqual([
      "Phantom",
      "Solflare",
      "Backpack",
    ]);
  });

  it("gives Backpack its real name, URL and icon — no fake installed state", () => {
    const backpack = createAdapterWallets().find((a) => a.name === "Backpack");
    expect(backpack).toBeDefined();
    expect(backpack?.url).toBe("https://backpack.app");
    expect(backpack?.icon).toMatch(/^data:image\/png;base64,/);
  });

  it("reports no adapter as installed with no extension present", () => {
    for (const adapter of createAdapterWallets()) {
      expect(adapter.readyState).not.toBe(WalletReadyState.Installed);
    }
  });
});

describe("describeConnectError", () => {
  it("maps WalletNotReadyError to the not-installed notice naming the wallet", () => {
    const notice = describeConnectError(new WalletNotReadyError(), "Phantom");
    expect(notice.kind).toBe("not-installed");
    expect(notice.walletName).toBe("Phantom");
    expect(notice.message).toBe(notInstalledMessage("Phantom"));
    expect(notice.message).toContain("isn't installed");
  });

  it("maps WalletNotReadyError without a wallet name to a generic not-installed notice", () => {
    const notice = describeConnectError(new WalletNotReadyError(), null);
    expect(notice.kind).toBe("not-installed");
    expect(notice.message).toContain("isn't installed");
  });

  it("maps any other error to a failed notice carrying the message", () => {
    const notice = describeConnectError(new Error("user rejected"), "Solflare");
    expect(notice.kind).toBe("failed");
    expect(notice.walletName).toBe("Solflare");
    expect(notice.message).toContain("user rejected");
  });
});

describe("shouldShowNotInstalledNotice", () => {
  const base = {
    walletName: "Phantom",
    readyState: WalletReadyState.NotDetected as WalletReadyState | null,
    connected: false,
    connecting: false,
    dismissedFor: null as string | null,
  };

  it("shows for a selected, not-detected, disconnected wallet", () => {
    expect(shouldShowNotInstalledNotice(base)).toBe(true);
  });

  it("hides once the wallet is connected", () => {
    expect(shouldShowNotInstalledNotice({ ...base, connected: true })).toBe(false);
  });

  it("hides while connecting", () => {
    expect(shouldShowNotInstalledNotice({ ...base, connecting: true })).toBe(false);
  });

  it("hides for an installed wallet", () => {
    expect(
      shouldShowNotInstalledNotice({ ...base, readyState: WalletReadyState.Installed }),
    ).toBe(false);
  });

  it("hides for a loadable wallet", () => {
    expect(
      shouldShowNotInstalledNotice({ ...base, readyState: WalletReadyState.Loadable }),
    ).toBe(false);
  });

  it("hides with no wallet selected", () => {
    expect(shouldShowNotInstalledNotice({ ...base, walletName: null })).toBe(false);
  });

  it("hides after the user dismissed it for that wallet", () => {
    expect(shouldShowNotInstalledNotice({ ...base, dismissedFor: "Phantom" })).toBe(false);
  });

  it("shows again when a different wallet is selected after a dismiss", () => {
    expect(
      shouldShowNotInstalledNotice({ ...base, walletName: "Backpack", dismissedFor: "Phantom" }),
    ).toBe(true);
  });
});
