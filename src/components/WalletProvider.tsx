/**
 * Wallet provider: one active Devnet burner wallet at a time (demo A/B/C or
 * the user's own burner), with a signing PmAmmClient. Switching wallets is a
 * local signer change only. No popups, no extensions, devnet play money only.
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
import {
  createBurnerClient,
  ensureFunded,
  exportBurner,
  getBalances,
  loadOrCreateBurner,
  resetBurner,
  type Balances,
} from "@/lib/predict/burner";
import { getConnection } from "@/lib/solana/connection";
import {
  ACTIVE_WALLET_KEY,
  ALL_WALLETS,
  PERSONAL_BURNER,
  type DemoWalletIdentity,
} from "@/lib/wallet/demo-wallets";

export type WalletStatus = "loading" | "funding" | "ready" | "error";

export interface WalletState {
  identity: DemoWalletIdentity;
  publicKey: PublicKey | null;
  client: PmAmmClient | null;
  balances: Balances | null;
  status: WalletStatus;
  error: string | null;
  switchWallet: (id: DemoWalletIdentity["id"]) => void;
  refresh: () => Promise<void>;
  exportKey: () => string | null;
  reset: () => void;
  /** Sign an arbitrary message (e.g. SIWS) with the active burner keypair. */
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
  const [balances, setBalances] = useState<Balances | null>(null);
  const [status, setStatus] = useState<WalletStatus>("loading");
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);

  const identity = useMemo(
    () => ALL_WALLETS.find((w) => w.id === identityId) ?? PERSONAL_BURNER,
    [identityId],
  );

  const setup = useCallback(async (id: DemoWalletIdentity["id"]) => {
    const ident = ALL_WALLETS.find((w) => w.id === id) ?? PERSONAL_BURNER;
    setStatus("loading");
    setError(null);
    try {
      const connection = getConnection();
      const kp = loadOrCreateBurner(ident.storageKey);
      const c = createBurnerClient(connection, kp);
      if (!mounted.current) return;
      setPublicKey(kp.publicKey);
      setClient(c);
      setStatus("funding");
      const { balances: b, fund } = await ensureFunded(connection, kp.publicKey);
      if (!mounted.current) return;
      setBalances(b);
      if (fund && !fund.funded) {
        setError(`Faucet: ${fund.reason}`);
      }
      setStatus("ready");
    } catch (e) {
      if (!mounted.current) return;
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

  const switchWallet = useCallback(
    (id: DemoWalletIdentity["id"]) => {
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

  const exportKey = useCallback(() => exportBurner(identity.storageKey), [identity]);

  const signMessage = useCallback(
    async (message: Uint8Array): Promise<Uint8Array> => {
      // The burner keypair lives in localStorage (devnet-only pattern); signing
      // a SIWS message locally with it is the same trust model as signing a
      // transaction with it. tweetnacl Ed25519, detached signature.
      const nacl = await import("tweetnacl");
      const kp = loadOrCreateBurner(identity.storageKey);
      return nacl.sign.detached(message, kp.secretKey);
    },
    [identity],
  );

  const reset = useCallback(() => {
    resetBurner(identity.storageKey);
    void setup(identity.id);
  }, [identity, setup]);

  const value: WalletState = {
    identity,
    publicKey,
    client,
    balances,
    status,
    error,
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
