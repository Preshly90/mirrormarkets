/**
 * useMarkets — batched market reads with disciplined polling (HARD CONSTRAINT #3).
 * One RPC call per refresh (`fetchAllMarkets(443)` via listMarkets), poll every
 * >= 15s, paused when the tab is hidden. Never a per-market RPC loop.
 */
"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { getConnection } from "@/lib/solana/connection";
import { getReadOnlyClient } from "@/lib/predict/client";
import { listMarkets, type MarketView } from "@/lib/predict/markets";
import { MARKET_POLL_MS } from "@/lib/predict/constants";

export interface MarketsState {
  markets: MarketView[];
  loading: boolean;
  error: string | null;
  updatedAt: number | null;
  refresh: () => Promise<void>;
}

export function useMarkets(): MarketsState {
  const [markets, setMarkets] = useState<MarketView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const mounted = useRef(true);
  const inFlight = useRef(false);

  const refresh = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      const client = getReadOnlyClient(getConnection());
      const list = await listMarkets(client);
      if (!mounted.current) return;
      setMarkets(list);
      setError(null);
      setUpdatedAt(Date.now());
    } catch (e) {
      if (!mounted.current) return;
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      inFlight.current = false;
      if (mounted.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    const tick = () => {
      // Pause polling when the tab is hidden (rate-limit discipline).
      if (document.hidden) return;
      void refresh();
    };
    const id = setInterval(tick, MARKET_POLL_MS);
    document.addEventListener("visibilitychange", tick);
    return () => {
      mounted.current = false;
      clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [refresh]);

  return { markets, loading, error, updatedAt, refresh };
}
