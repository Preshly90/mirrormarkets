/**
 * useOracleMarket — is this market oracle-settled, and what does the chain say?
 *
 * Detection: a market is an oracle market when the sync-oracle route has
 * indexed an oracle_markets row for it (wrapper-created markets only).
 * Creator-resolved markets never get a row, so they can never be presented
 * as oracle-settled.
 *
 * Data: the Supabase row is display cache. The OracleMarketConfig is ALSO
 * read from chain (when the program is deployed) and wins over the cache
 * for anything settlement-related; a mismatch is surfaced via
 * `chainError` / the "verifying on-chain" note, never silently resolved in
 * favour of the DB.
 */
"use client";

import { useEffect, useState } from "react";
import type { PublicKey } from "@solana/web3.js";
import { getConnection } from "@/lib/solana/connection";
import { getSupabase } from "@/lib/supabase/client";
import type { Database } from "@/lib/supabase/types";
import {
  fetchOracleConfig,
  type OracleMarketConfig,
} from "@/lib/predict/oracle";
import { readOnlySettlementProvider } from "@/lib/predict/oracle-sync";

export type OracleMarketRow =
  Database["public"]["Tables"]["oracle_markets"]["Row"];

export type SettlementEventRow =
  Database["public"]["Tables"]["settlement_events"]["Row"];

export interface OracleMarketState {
  /** True when an oracle_markets row (or a chain config) exists. */
  isOracle: boolean;
  /** Supabase display cache row, if indexed yet. */
  row: OracleMarketRow | null;
  /** Chain-truth config, when the program is deployed and readable. */
  chainConfig: OracleMarketConfig | null;
  /** Indexed SettlementEvent row, if the indexer has filled it in yet.
   *  Carries the real settle signature + settler from the confirmed settle
   *  transaction; null until the indexer runs (or if never settled). */
  event: SettlementEventRow | null;
  /** True while either read is in flight. */
  loading: boolean;
  /** Chain read failed (e.g. program not deployed); cache still usable. */
  chainError: string | null;
}

export function useOracleMarket(
  marketId: number,
  marketPda: PublicKey | null,
): OracleMarketState {
  const [row, setRow] = useState<OracleMarketRow | null>(null);
  const [chainConfig, setChainConfig] = useState<OracleMarketConfig | null>(null);
  const [event, setEvent] = useState<SettlementEventRow | null>(null);
  const [loading, setLoading] = useState(true);
  const [chainError, setChainError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setChainError(null);
    setChainConfig(null);
    setRow(null);
    setEvent(null);

    const sb = getSupabase();
    const cachePromise = sb
      ? sb
          .from("oracle_markets")
          .select("*")
          .eq("market_id", marketId)
          .maybeSingle()
          .then(
            ({ data }) => {
              if (!cancelled && data) setRow(data);
            },
            () => {
              /* cache miss is fine — chain read below still runs */
            },
          )
      : Promise.resolve();

    // Latest indexed settlement event for this market (one settle per
    // market; the newest row wins if a re-index ever duplicates).
    const eventPromise = sb
      ? sb
          .from("settlement_events")
          .select("*")
          .eq("market_id", marketId)
          .order("created_at", { ascending: false })
          .limit(1)
          .then(
            ({ data }) => {
              if (!cancelled && data && data.length > 0) setEvent(data[0]);
            },
            () => {
              /* no event indexed yet — the receipt shows signature/settler as unavailable */
            },
          )
      : Promise.resolve();

    const chainPromise = marketPda
      ? fetchOracleConfig(readOnlySettlementProvider(getConnection()), marketPda)
          .then((config) => {
            if (!cancelled) setChainConfig(config);
          })
          .catch((e) => {
            if (!cancelled)
              setChainError(e instanceof Error ? e.message : String(e));
          })
      : Promise.resolve();

    void Promise.all([cachePromise, eventPromise, chainPromise]).then(() => {
      if (!cancelled) setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [marketId, marketPda?.toBase58()]);

  return {
    isOracle: row !== null || chainConfig !== null,
    row,
    chainConfig,
    event,
    loading,
    chainError,
  };
}
