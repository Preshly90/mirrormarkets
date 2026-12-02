/**
 * scripts/verify-setup.ts — readiness check. Verifies the devnet guard,
 * RPC reachability, the live market count (one batched call), and whether
 * Supabase is configured. Prints a readiness summary. Exits 0 even when
 * Supabase is absent (social features degrade gracefully); exits 1 only
 * when the chain side is unreachable.
 *
 * Usage: npx tsx scripts/verify-setup.ts
 */
import { getReadOnlyClient } from "../src/lib/predict/client";
import { listMarkets } from "../src/lib/predict/markets";
import { CLUSTER, PROGRAM_ID, MUSDC_MINT, RPC_URL } from "../src/lib/predict/constants";
import { supabaseServerConfigured, supabaseConfigured } from "../src/lib/config";
import { connection, guardDevnet } from "./common";

async function main() {
  console.log("MirrorMarkets — setup verification (Devnet only)\n");
  let ok = true;

  try {
    guardDevnet();
    console.log("  [ok] devnet guard: cluster=devnet, mainnet mint blocklisted");
  } catch (e) {
    console.log(`  [FAIL] devnet guard: ${(e as Error).message}`);
    ok = false;
  }
  console.log(`  cluster: ${CLUSTER}`);
  console.log(`  RPC: ${RPC_URL}`);
  console.log(`  program: ${PROGRAM_ID.toBase58()}`);
  console.log(`  mUSDC mint: ${MUSDC_MINT.toBase58()}`);

  const conn = connection();
  try {
    const version = await conn.getVersion();
    const slot = await conn.getSlot("confirmed");
    console.log(`  [ok] RPC reachable: solana-core ${version["solana-core"]}, slot ${slot}`);
  } catch (e) {
    console.log(`  [FAIL] RPC unreachable: ${(e as Error).message}`);
    ok = false;
  }

  try {
    const markets = await listMarkets(getReadOnlyClient(conn));
    const active = markets.filter((m) => m.status === "active").length;
    console.log(`  [ok] live markets: ${markets.length} total, ${active} active`);
    if (active === 0) console.log("  (no active markets — run scripts/create-demo-markets.ts)");
  } catch (e) {
    console.log(`  [FAIL] could not list markets: ${(e as Error).message}`);
    ok = false;
  }

  console.log(`  Supabase (browser): ${supabaseConfigured() ? "[ok] configured" : "[missing] social features will return 503"}`);
  console.log(`  Supabase (server): ${supabaseServerConfigured() ? "[ok] service-role key present" : "[missing] no Supabase credentials — API routes return 503, app still builds/runs"}`);
  console.log(`  BUILDER_WALLET_SECRET: ${process.env.BUILDER_WALLET_SECRET ? "[ok] present" : "[missing] demo-market script will generate one"}`);
  console.log(`  SUPABASE_JWT_SECRET: ${process.env.SUPABASE_JWT_SECRET ? "[ok] present" : "[missing] SIWS sessions cannot be minted"}`);

  console.log(ok ? "\nReadiness: CHAIN READY." : "\nReadiness: BLOCKED — see failures above.");
  process.exit(ok ? 0 : 1);
}

main().catch((e) => {
  console.error("verify-setup failed:", (e as Error).message);
  process.exit(1);
});
