/**
 * useAuth — SIWS session for the active wallet. Flow: fetch a nonce from the
 * server -> sign the SIWS message with the burner keypair -> POST the signature
 * -> server verifies (Ed25519, single-use nonce, 10-min expiry) and returns a
 * session JWT -> stored in localStorage and sent as `Authorization: Bearer`
 * to API routes, which verify it themselves (verifySessionJwt).
 *
 * The browser deliberately holds NO Supabase Auth session: GoTrue looks the
 * JWT's `sub` up in auth.users, and wallet-derived UUIDs have no row there,
 * so setSession() throws "User from sub claim in JWT does not exist". All
 * writes go through API routes with the service-role client instead, so the
 * session here is just the stored JWT plus an expiry check. Degrades
 * gracefully when Supabase is not configured.
 */
"use client";

import { useCallback, useEffect, useState } from "react";
import { useWallet } from "@/components/WalletProvider";
import { siwsMessage } from "@/lib/auth/siws";
import { isSessionTokenFresh } from "@/lib/auth/session-token";
import { supabaseConfigured } from "@/lib/config";

const SESSION_KEY = "mirror-siws-session";

/**
 * Read the stored SIWS JWT for this wallet, or null when there is no session
 * (or the stored session belongs to another wallet). API routes that require
 * a session take it as `Authorization: Bearer <token>`.
 */
export function getSiwsToken(walletAddress: string | null): string | null {
  if (!walletAddress) return null;
  try {
    const saved = localStorage.getItem(SESSION_KEY);
    if (!saved) return null;
    const { wallet, token } = JSON.parse(saved) as { wallet: string; token: string };
    return wallet === walletAddress && token ? token : null;
  } catch {
    return null;
  }
}

export interface AuthState {
  configured: boolean;
  authenticated: boolean;
  walletAddress: string | null;
  signingIn: boolean;
  error: string | null;
  signIn: () => Promise<void>;
  signOut: () => void;
}

export function useAuth(): AuthState {
  const { publicKey, signMessage } = useWallet();
  const [authenticated, setAuthenticated] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const walletAddress = publicKey?.toBase58() ?? null;

  useEffect(() => {
    // A wallet switch invalidates the session (the JWT is bound to the wallet).
    // Restore from localStorage when the stored JWT is for this wallet and
    // has not expired. No Supabase Auth session is created (see header).
    setAuthenticated(false);
    try {
      const saved = localStorage.getItem(SESSION_KEY);
      if (saved && walletAddress) {
        const { wallet, token } = JSON.parse(saved) as { wallet: string; token: string };
        if (wallet === walletAddress && token) {
          if (isSessionTokenFresh(token)) {
            setAuthenticated(true);
          } else {
            localStorage.removeItem(SESSION_KEY);
          }
        }
      }
    } catch {
      /* ignore */
    }
  }, [walletAddress]);

  const signIn = useCallback(async () => {
    if (!publicKey) {
      setError("No wallet connected.");
      return;
    }
    if (!supabaseConfigured()) {
      setError("Supabase is not configured yet — social features are unavailable.");
      return;
    }
    setSigningIn(true);
    setError(null);
    try {
      const address = publicKey.toBase58();
      const nonceRes = await fetch("/api/auth/nonce", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ walletAddress: address }),
      });
      const nonceBody = await nonceRes.json();
      if (!nonceRes.ok) throw new Error(nonceBody.error ?? "Could not get a sign-in nonce.");
      const message = siwsMessage(address, nonceBody.nonce as string);
      const signature = await signMessage(new TextEncoder().encode(message));
      const verifyRes = await fetch("/api/auth/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          walletAddress: address,
          nonce: nonceBody.nonce,
          signature: Buffer.from(signature).toString("base64"),
        }),
      });
      const verifyBody = await verifyRes.json();
      if (!verifyRes.ok) throw new Error(verifyBody.error ?? "Signature verification failed.");
      localStorage.setItem(
        SESSION_KEY,
        JSON.stringify({ wallet: address, token: verifyBody.token }),
      );
      setAuthenticated(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSigningIn(false);
    }
  }, [publicKey, signMessage]);

  const signOut = useCallback(() => {
    localStorage.removeItem(SESSION_KEY);
    setAuthenticated(false);
  }, []);

  return {
    configured: supabaseConfigured(),
    authenticated,
    walletAddress,
    signingIn,
    error,
    signIn,
    signOut,
  };
}
