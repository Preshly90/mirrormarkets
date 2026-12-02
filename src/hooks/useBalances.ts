/**
 * useBalances — SOL + mUSDC + YES/NO token balances for a wallet (optionally
 * scoped to one market). Batched where possible; refresh on demand after trades.
 */
"use client";

import { useCallback, useEffect, useState } from "react";
import { PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { getConnection } from "@/lib/solana/connection";
import { MUSDC_MINT } from "@/lib/predict/constants";
import { LAMPORTS_PER_SOL } from "@solana/web3.js";

export interface TokenBalances {
  sol: number;
  usdc: number; // human mUSDC
  yes: number; // raw token units (YES/NO tokens are 6-dp like mUSDC)
  no: number;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
}

export function useBalances(
  owner: PublicKey | null,
  market?: { yesMint: PublicKey; noMint: PublicKey } | null,
): TokenBalances {
  const [sol, setSol] = useState(0);
  const [usdc, setUsdc] = useState(0);
  const [yes, setYes] = useState(0);
  const [no, setNo] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!owner) return;
    setLoading(true);
    try {
      const connection = getConnection();
      const usdcAta = getAssociatedTokenAddressSync(MUSDC_MINT, owner);
      const atas = [usdcAta];
      if (market) {
        atas.push(getAssociatedTokenAddressSync(market.yesMint, owner));
        atas.push(getAssociatedTokenAddressSync(market.noMint, owner));
      }
      const [lamports, ...tokenBalances] = await Promise.all([
        connection.getBalance(owner),
        ...atas.map((ata) =>
          connection
            .getTokenAccountBalance(ata)
            .then((b) => Number(b.value.amount))
            .catch(() => 0),
        ),
      ]);
      setSol(lamports / LAMPORTS_PER_SOL);
      setUsdc(tokenBalances[0] / 1_000_000);
      setYes(tokenBalances[1] ?? 0);
      setNo(tokenBalances[2] ?? 0);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [owner, market?.yesMint?.toBase58(), market?.noMint?.toBase58()]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { sol, usdc, yes, no, loading, error, refresh };
}
