/**
 * scripts/probe-duration.ts — find the pm-AMM program's minimum market
 * duration WITHOUT spending SOL: simulate initializeMarket for several
 * durations and report which pass the on-chain InvalidDuration check.
 * Simulation only — no transaction is ever sent.
 *
 * Usage: npx tsx scripts/probe-duration.ts
 */
import { Transaction } from "@solana/web3.js";
import { createBurnerClient } from "../src/lib/predict/burner";
import { connection, guardDevnet, loadOrCreateKeypair } from "./common";

const DURATIONS = [7200, 3600, 1800, 1200, 900, 600, 300];

async function main() {
  guardDevnet();
  const conn = connection();
  const builder = loadOrCreateKeypair("BUILDER_WALLET_SECRET");
  const client = createBurnerClient(conn, builder);
  console.log(`Probing initializeMarket durations (simulation only)…`);

  for (const durationSecs of DURATIONS) {
    // randomU48-style id, same as send.createMarket uses.
    const marketId = Math.floor(Math.random() * 2 ** 48);
    const endTs = Math.floor(Date.now() / 1000) + durationSecs;
    try {
      const ix = await client.ix.initializeMarket({
        authority: builder.publicKey,
        marketId,
        endTs,
        name: "probe — duration check",
        initialPriceBps: 5000,
      });
      const tx = new Transaction().add(ix);
      tx.feePayer = builder.publicKey;
      tx.recentBlockhash = (await conn.getLatestBlockhash("confirmed")).blockhash;
      const sim = await conn.simulateTransaction(tx, undefined);
      const err = sim.value.err;
      if (!err) {
        console.log(`  ${durationSecs}s: OK (simulation passed)`);
      } else {
        const logs = (sim.value.logs ?? []).join(" | ");
        const m = logs.match(/InvalidDuration|Error Number: (\d+)/);
        console.log(`  ${durationSecs}s: FAIL — ${m ? m[0] : JSON.stringify(err)}`);
      }
    } catch (e) {
      console.log(`  ${durationSecs}s: ERROR — ${(e as Error).message.slice(0, 200)}`);
    }
  }
  console.log("Done. No transactions were sent.");
}

main().catch((e) => {
  console.error("probe-duration failed:", (e as Error).message);
  process.exit(1);
});
