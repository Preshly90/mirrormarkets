import { describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import {
  adapterWalletToAnchorWallet,
  externalIdentity,
  resolveActiveWallet,
  resolveSignMessageTarget,
} from "@/lib/wallet/resolve-active-wallet";
import { DEMO_WALLETS, PERSONAL_BURNER } from "@/lib/wallet/demo-wallets";

// Wallet-connect mode resolution: no wallet extension needed — everything
// here is pure. The adapter wallet wins only when it is connected AND
// reports a public key; otherwise the burner stays active.

const ADAPTER_KEY = Keypair.generate().publicKey;

describe("resolveActiveWallet", () => {
  it("resolves external mode when the adapter is connected with a public key", () => {
    const r = resolveActiveWallet({
      adapterConnected: true,
      adapterPublicKey: ADAPTER_KEY,
      adapterWalletName: "Phantom",
      burnerIdentity: PERSONAL_BURNER,
    });
    expect(r.mode).toBe("external");
    expect(r.identity.id).toBe("external");
    expect(r.identity.label).toBe("Connected wallet (Phantom)");
    expect(r.publicKey?.toBase58()).toBe(ADAPTER_KEY.toBase58());
  });

  it("labels the external identity without a wallet name", () => {
    expect(externalIdentity(null).label).toBe("Connected wallet");
    expect(externalIdentity("Solflare").label).toBe("Connected wallet (Solflare)");
  });

  it("never exposes a burner storage key for the external identity", () => {
    expect(externalIdentity("Phantom").storageKey).toBe("");
  });

  it("resolves burner mode when the adapter is disconnected", () => {
    const r = resolveActiveWallet({
      adapterConnected: false,
      adapterPublicKey: null,
      burnerIdentity: DEMO_WALLETS[0],
    });
    expect(r.mode).toBe("burner");
    expect(r.identity).toBe(DEMO_WALLETS[0]);
    expect(r.publicKey).toBeNull();
  });

  it("stays on the burner when connected but no public key has arrived yet", () => {
    const r = resolveActiveWallet({
      adapterConnected: true,
      adapterPublicKey: null,
      burnerIdentity: DEMO_WALLETS[1],
    });
    expect(r.mode).toBe("burner");
    expect(r.identity).toBe(DEMO_WALLETS[1]);
  });

  it("stays on the burner when a public key exists but the adapter is not connected", () => {
    const r = resolveActiveWallet({
      adapterConnected: false,
      adapterPublicKey: ADAPTER_KEY,
      burnerIdentity: PERSONAL_BURNER,
    });
    expect(r.mode).toBe("burner");
    expect(r.publicKey).toBeNull();
  });
});

describe("resolveSignMessageTarget", () => {
  it("routes burner signMessage to the burner in burner mode", () => {
    expect(
      resolveSignMessageTarget({ isExternal: false, adapterSupportsSignMessage: true }),
    ).toBe("burner");
  });

  it("routes external signMessage to the adapter when it supports signing", () => {
    expect(
      resolveSignMessageTarget({ isExternal: true, adapterSupportsSignMessage: true }),
    ).toBe("adapter");
  });

  it("reports unsupported when the external wallet cannot sign messages", () => {
    expect(
      resolveSignMessageTarget({ isExternal: true, adapterSupportsSignMessage: false }),
    ).toBe("unsupported");
  });
});

describe("adapterWalletToAnchorWallet", () => {
  const signTransaction = async <T>(tx: T): Promise<T> => tx;
  const signAllTransactions = async <T>(txs: T[]): Promise<T[]> => txs;

  it("builds an Anchor wallet from a signing-capable adapter state", () => {
    const w = adapterWalletToAnchorWallet({
      publicKey: ADAPTER_KEY,
      signTransaction,
      signAllTransactions,
    });
    expect(w).not.toBeNull();
    expect(w!.publicKey.toBase58()).toBe(ADAPTER_KEY.toBase58());
  });

  it("returns null when the adapter cannot sign transactions", () => {
    expect(
      adapterWalletToAnchorWallet({
        publicKey: ADAPTER_KEY,
        signTransaction: undefined,
        signAllTransactions,
      }),
    ).toBeNull();
    expect(
      adapterWalletToAnchorWallet({
        publicKey: null,
        signTransaction,
        signAllTransactions,
      }),
    ).toBeNull();
  });
});
