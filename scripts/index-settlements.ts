/**
 * Settlement indexer — standalone run (§5.1).
 *
 * Scans the wrapper program's recent signatures for SettlementEvents and
 * fills in the real settle_signature + settler + slot in Supabase
 * (settlement_events rows + oracle_markets). Same code the sync-oracle
 * route runs after the config sync; use this script for a deeper scan
 * (older signatures via --before) or a manual keeper run.
 *
 * Usage:
 *   npx tsx scripts/index-settlements.ts [--limit 100] [--before <signature>]
 *
 * Reads .env.local (Supabase service-role key via getServiceClient) and
 * refuses to run against anything but devnet. Safe to run repeatedly:
 * already-indexed signatures are skipped and event upserts are
 * idempotent (onConflict settle_signature). Poll no faster than every
 * 15 s; in practice a run every few minutes (or after a known settlement)
 * is plenty.
 */
import { connection, guardDevnet } from "./common";
import { getServiceClient } from "../src/lib/supabase/server";
import { indexSettlementEvents } from "../src/lib/predict/settlement-indexer";

function parseArgs(): { limit?: number; before?: string } {
  const args = process.argv.slice(2);
  const out: { limit?: number; before?: string } = {};
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--limit") out.limit = Number(args[i + 1]);
    if (args[i] === "--before") out.before = args[i + 1];
  }
  return out;
}

async function main() {
  guardDevnet();
  const { limit, before } = parseArgs();
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 1000)) {
    throw new Error("--limit must be an integer between 1 and 1000.");
  }
  const result = await indexSettlementEvents(connection(), getServiceClient(), {
    limit,
    before,
  });
  console.log(JSON.stringify(result, null, 2));
  if (result.mismatches.length > 0) {
    console.error(
      `WARNING: ${result.mismatches.length} reconciliation mismatch(es) — ` +
        "indexed event data disagrees with the on-chain config; oracle_markets " +
        "was NOT overwritten for those markets. See the mismatches above.",
    );
    process.exitCode = 2;
  }
  if (result.settledWithoutEvent.length > 0) {
    console.error(
      `NOTE: settled on-chain with no event found in this scan window: ` +
        `${result.settledWithoutEvent.join(", ")} — re-run with --before to page deeper.`,
    );
  }
}

main().catch((e) => {
  console.error(`index-settlements failed: ${(e as Error).message}`);
  process.exit(1);
});
