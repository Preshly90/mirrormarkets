/**
 * POST /api/markets/sync-oracle — index on-chain oracle configs into
 * public.oracle_markets + public.settlement_events.
 *
 * Chain-read only: it fetches OracleMarketConfig accounts from the wrapper
 * program and the pm-AMM markets they point at, then upserts. It takes no
 * body and NEVER accepts settlement data from a client request — only from
 * a chain read. While the settlement program is not deployed it answers 503
 * with a clear message (oracle settlement is not operational yet).
 */
import { getConnection } from "@/lib/solana/connection";
import { err, json, serviceOr503 } from "@/lib/api/http";
import {
  SettlementNotDeployedError,
  syncOracleMarketsFromChain,
} from "@/lib/predict/oracle-sync";

export const dynamic = "force-dynamic";

export async function POST() {
  const [sb, notConfigured] = serviceOr503();
  if (!sb) return notConfigured;
  try {
    const result = await syncOracleMarketsFromChain(getConnection(), sb);
    return json(result);
  } catch (e) {
    if (e instanceof SettlementNotDeployedError) {
      return err(e.message, 503);
    }
    return err(`Could not sync oracle markets: ${(e as Error).message}`, 502);
  }
}
