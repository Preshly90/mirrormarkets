/**
 * POST /api/markets/sync-oracle — index on-chain oracle configs into
 * public.oracle_markets + public.settlement_events.
 *
 * Chain-read only: it fetches OracleMarketConfig accounts from the wrapper
 * program and the pm-AMM markets they point at, then upserts. It takes no
 * body and NEVER accepts settlement data from a client request — only from
 * a chain read. While the settlement program is not deployed it answers 503
 * with a clear message (oracle settlement is not operational yet).
 *
 * After the config sync it runs the settlement indexer (§5.1): it scans
 * the wrapper program's recent signatures for SettlementEvents and fills
 * in the real settle_signature + settler + slot that the program itself
 * cannot know, creating settlement_events rows idempotently. The indexer
 * is best-effort here — if the devnet RPC fails or rate-limits, the route
 * still returns the config sync result with `indexerError` set, so a flaky
 * indexer never fails the config sync. For a deeper scan (older
 * signatures, `before` cursor) use scripts/index-settlements.ts.
 */
import { getConnection } from "@/lib/solana/connection";
import { err, json, serviceOr503 } from "@/lib/api/http";
import {
  SettlementNotDeployedError,
  syncOracleMarketsFromChain,
} from "@/lib/predict/oracle-sync";
import { indexSettlementEvents } from "@/lib/predict/settlement-indexer";

export const dynamic = "force-dynamic";

export async function POST() {
  const [sb, notConfigured] = serviceOr503();
  if (!sb) return notConfigured;
  try {
    const connection = getConnection();
    const result = await syncOracleMarketsFromChain(connection, sb);
    try {
      const indexer = await indexSettlementEvents(connection, sb);
      return json({ ...result, indexer });
    } catch (e) {
      // Best-effort: the config sync above already succeeded.
      return json({
        ...result,
        indexer: null,
        indexerError: `Settlement indexer failed: ${(e as Error).message}`,
      });
    }
  } catch (e) {
    if (e instanceof SettlementNotDeployedError) {
      return err(e.message, 503);
    }
    return err(`Could not sync oracle markets: ${(e as Error).message}`, 502);
  }
}
