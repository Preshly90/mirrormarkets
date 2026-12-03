/**
 * Wallet provider: one active Devnet wallet at a time.
 *
 * Two signer modes, one `useWallet()` surface:
 * - "burner" (default): a demo A/B/C or personal burner keypair from
 *   localStorage, funded via the pm-AMM faucet. No popups, no extensions,
 *   devnet play money only.
 * - "external": a wallet connected through the Solana Wallet Adapter
 *   (Phantom / Solflare / Backpack). The adapter wallet signs transactions
 *   and SIWS messages; the app never touches its keys, and only reads its
 *   balances. The faucet is called for it only when the user taps
 *   "Claim mUSDC" in the WalletBar (`claimMusdc`) — never automatically on
 *   connect or page load. Disconnecting the adapter falls back to the last
 *   burner wallet from localStorage.
 *
 * Switching wallets is a local signer change only. While an external wallet
 * is connected, switchWallet is a no-op — switching back to a burner happens
 * via Disconnect (see disconnectExternal).
 */
"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { PublicKey } from "@solana/web3.js";
import type { PmAmmClient } from "@pm-amm/sdk";
import { AnchorProvider } from "@anchor-lang/core";
import { useWallet as useAdapterWallet } from "@solana/wallet-adapter-react";
import {
  ensureFunded,
  exportBurner,
  fundBurner,
  getBalances,
  keypairWallet,
  loadOrCreateBurner,
  resetBurner,
  type Balances,
  type FundResult,
} from "@/lib/predict/burner";
import { getSigningClient } from "@/lib/predict/client";
import { getConnection } from "@/lib/solana/connection";
import {
  ACTIVE_WALLET_KEY,
  ALL_WALLETS,
  PERSONAL_BURNER,
  type DemoWalletIdentity,
} from "@/lib/wallet/demo-wallets";
import {
  adapterWalletToAnchorWallet,
  resolveActiveWallet,
  resolveSignMessageTarget,
  type AnchorCompatibleWallet,
} from "@/lib/wallet/resolve-active-wallet";
import { runExternalClaim } from "@/lib/wallet/external-claim";

export type WalletStatus = "loading" | "funding" | "ready" | "error";

export interface WalletState {
  identity: DemoWalletIdentity;
  publicKey: PublicKey | null;
  client: PmAmmClient | null;
  /** The Anchor provider behind `client` (burner or adapter wallet). */
  provider: AnchorProvider | null;
  balances: Balances | null;
  status: WalletStatus;
  error: string | null;
  /** True while an adapter wallet is the active signer. */
  isExternal: boolean;
  /** Adapter wallet name (e.g. "Phantom") while external, else null. */
  externalWalletName: string | null;
  /** Disconnect the adapter wallet and fall back to the last burner. */
  disconnectExternal: () => Promise<void>;
  /**
   * Manual faucet claim for a connected external wallet: 1,000 mUSDC, once
   * per wallet per hour, 0 SOL. Manual tap only — no effect ever calls it,
   * and it refuses for burner wallets (they keep their auto-fund on setup).
   * On success the balances are refreshed from chain before resolving.
   */
  claimMusdc: () => Promise<FundResult>;
  switchWallet: (id: DemoWalletIdentity["id"]) => void;
  refresh: () => Promise<void>;
  exportKey: () => string | null;
  reset: () => void;
  /** Sign an arbitrary message (e.g. SIWS) with the active wallet. */
  signMessage: (message: Uint8Array) => Promise<Uint8Array>;
}

const WalletContext = createContext<WalletState | null>(null);

function readActiveId(): DemoWalletIdentity["id"] {
  try {
    const saved = localStorage.getItem(ACTIVE_WALLET_KEY) as DemoWalletIdentity["id"] | null;
    if (saved && ALL_WALLETS.some((w) => w.id === saved)) return saved;
  } catch {
    /* ignore */
  }
  return PERSONAL_BURNER.id;
}

export function WalletProvider({ children }: { children: ReactNode }) {
  const [identityId, setIdentityId] = useState<DemoWalletIdentity["id"]>(PERSONAL_BURNER.id);
  const [publicKey, setPublicKey] = useState<PublicKey | null>(null);
  const [client, setClient] = useState<PmAmmClient | null>(null);
  const [provider, setProvider] = useState<AnchorProvider | null>(null);
  const [balances, setBalances] = useState<Balances | null>(null);
  const [status, setStatus] = useState<WalletStatus>("loading");
  const [error, setError] = useState<string | null>(null);
  const [isExternal, setIsExternal] = useState(false);
  const [externalWalletName, setExternalWalletName] = useState<string | null>(null);
  const mounted = useRef(true);
  /** Mirrors isExternal for async guards (burner setup racing an adapter connect). */
  const externalActiveRef = useRef(false);
  /** In-flight guard for manual faucet claims (see claimMusdc). */
  const claimInFlightRef = useRef(false);

  // Adapter state (this provider nests INSIDE SolanaWalletProvider).
  const adapter = useAdapterWallet();
  const adapterRef = useRef(adapter);
  adapterRef.current = adapter;
  const adapterConnected = adapter.connected;
  const adapterPublicKey = adapter.publicKey;
  const adapterWalletName = adapter.wallet?.adapter.name ?? null;

  const identity = useMemo(() => {
    const burner = ALL_WALLETS.find((w) => w.id === identityId) ?? PERSONAL_BURNER;
    return resolveActiveWallet({
      adapterConnected,
      adapterPublicKey,
      adapterWalletName,
      burnerIdentity: burner,
    }).identity;
  }, [adapterConnected, adapterPublicKey, adapterWalletName, identityId]);

  const setup = useCallback(async (id: DemoWalletIdentity["id"]) => {
    // An adapter wallet took over while this was queued: do nothing.
    if (externalActiveRef.current) return;
    const ident = ALL_WALLETS.find((w) => w.id === id) ?? PERSONAL_BURNER;
    setStatus("loading");
    setError(null);
    try {
      const connection = getConnection();
      const kp = loadOrCreateBurner(ident.storageKey);
      const prov = new AnchorProvider(connection, keypairWallet(kp), {
        commitment: "confirmed",
      });
      const c = getSigningClient(prov);
      if (!mounted.current || externalActiveRef.current) return;
      setProvider(prov);
      setPublicKey(kp.publicKey);
      setClient(c);
      setStatus("funding");
      const { balances: b, fund } = await ensureFunded(connection, kp.publicKey);
      if (!mounted.current || externalActiveRef.current) return;
      setBalances(b);
      if (fund && !fund.funded) {
        setError(`Faucet: ${fund.reason}`);
      }
      setStatus("ready");
    } catch (e) {
      if (!mounted.current || externalActiveRef.current) return;
      setError(e instanceof Error ? e.message : String(e));
      setStatus("error");
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    const initial = readActiveId();
    setIdentityId(initial);
    void setup(initial);
    return () => {
      mounted.current = false;
    };
  }, [setup]);

  // External wallet connected: it becomes the active signer. Balances are
  // read on connect; the faucet is only called when the user taps
  // Claim mUSDC (see claimMusdc) — never automatically.
  useEffect(() => {
    if (!adapterConnected || !adapterPublicKey) return;
    const anchorWallet: AnchorCompatibleWallet | null = adapterWalletToAnchorWallet(
      adapterRef.current,
    );
    externalActiveRef.current = true;
    setIsExternal(true);
    setExternalWalletName(adapterWalletName);
    if (!anchorWallet) {
      setError("Connected wallet cannot sign transactions on this device.");
      setStatus("error");
      return;
    }
    try {
      const connection = getConnection();
      const prov = new AnchorProvider(connection, anchorWallet, {
        commitment: "confirmed",
      });
      const c = getSigningClient(prov);
      setProvider(prov);
      setPublicKey(adapterPublicKey);
      setClient(c);
      setStatus("loading");
      setError(null);
      void getBalances(connection, adapterPublicKey)
        .then((b) => {
          if (!mounted.current || !externalActiveRef.current) return;
          setBalances(b);
          setStatus("ready");
        })
        .catch((e: unknown) => {
          if (!mounted.current || !externalActiveRef.current) return;
          setError(e instanceof Error ? e.message : String(e));
          setStatus("error");
        });
    } catch (e) {
      if (!mounted.current) return;
      setError(e instanceof Error ? e.message : String(e));
      setStatus("error");
    }
  }, [adapterConnected, adapterPublicKey, adapterWalletName]);

  // Adapter disconnected: fall back to the last burner wallet.
  useEffect(() => {
    if (adapterConnected) return;
    if (!externalActiveRef.current) return;
    externalActiveRef.current = false;
    setIsExternal(false);
    setExternalWalletName(null);
    const lastBurner = readActiveId();
    setIdentityId(lastBurner);
    void setup(lastBurner);
  }, [adapterConnected, setup]);

  const disconnectExternal = useCallback(async () => {
    if (!externalActiveRef.current) return;
    try {
      await adapterRef.current.disconnect();
    } catch {
      // The adapter did not report a disconnect; restore the burner anyway
      // so the UI never strands the user on a dead external signer.
      externalActiveRef.current = false;
      setIsExternal(false);
      setExternalWalletName(null);
      const lastBurner = readActiveId();
      setIdentityId(lastBurner);
      void setup(lastBurner);
    }
    // On a clean disconnect the effect above restores the burner.
  }, [setup]);

  const switchWallet = useCallback(
    (id: DemoWalletIdentity["id"]) => {
      // Never switch burners underneath a connected wallet — the user
      // switches back via Disconnect.
      if (externalActiveRef.current) return;
      try {
        localStorage.setItem(ACTIVE_WALLET_KEY, id);
      } catch {
        /* ignore */
      }
      setIdentityId(id);
      void setup(id);
    },
    [setup],
  );

  const refresh = useCallback(async () => {
    if (!publicKey) return;
    const b = await getBalances(getConnection(), publicKey);
    if (mounted.current) setBalances(b);
  }, [publicKey]);

  const claimMusdc = useCallback(async (): Promise<FundResult> => {
    // Manual tap only — no effect ever calls this (see tests/external-claim).
    return runExternalClaim({
      isExternal: externalActiveRef.current,
      publicKey,
      connection: getConnection(),
      claim: fundBurner,
      refreshBalances: refresh,
      inFlight: claimInFlightRef,
    });
  }, [publicKey, refresh]);

  const exportKey = useCallback(() => {
    // An external wallet has no key to export.
    if (isExternal) return null;
    return exportBurner(identity.storageKey);
  }, [identity, isExternal]);

  const signMessage = useCallback(
    async (message: Uint8Array): Promise<Uint8Array> => {
      const target = resolveSignMessageTarget({
        isExternal,
        adapterSupportsSignMessage: !!adapterRef.current.signMessage,
      });
      if (target === "adapter") {
        return adapterRef.current.signMessage!(message);
      }
      if (target === "unsupported") {
        throw new Error(
          "This wallet does not support message signing — sign in with a burner wallet or a wallet that supports it.",
        );
      }
      // The burner keypair lives in localStorage (devnet-only pattern); signing
      // a SIWS message locally with it is the same trust model as signing a
      // transaction with it. tweetnacl Ed25519, detached signature.
      const nacl = await import("tweetnacl");
      const kp = loadOrCreateBurner(identity.storageKey);
      return nacl.sign.detached(message, kp.secretKey);
    },
    [identity, isExternal],
  );

  const reset = useCallback(() => {
    // No burner to reset while an external wallet is active.
    if (isExternal) return;
    resetBurner(identity.storageKey);
    void setup(identity.id);
  }, [identity, isExternal, setup]);

  const value: WalletState = {
    identity,
    publicKey,
    client,
    provider,
    balances,
    status,
    error,
    isExternal,
    externalWalletName,
    disconnectExternal,
    claimMusdc,
    switchWallet,
    refresh,
    exportKey,
    reset,
    signMessage,
  };

  return <WalletContext.Provider value={value}>{children}</WalletContext.Provider>;
}

export function useWallet(): WalletState {
  const ctx = useContext(WalletContext);
  if (!ctx) throw new Error("useWallet must be used inside <WalletProvider>");
  return ctx;
}
