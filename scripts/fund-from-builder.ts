/**
 * scripts/fund-from-builder.ts — transfer devnet SOL from the BUILDER wallet
 * (BUILDER_WALLET_SECRET, funded with 20 SOL via devnetfaucet.org) to the
 * three demo wallets A/B/C. The pm-AMM faucet's SOL reserve is empty and the
 * public RPC airdrop is closed (410 Gone), so the builder is the only SOL
 * source. Prints signatures + Solscan links. Never prints secrets.
 *
 * Usage: npx tsx scripts/fund-from-builder.ts [--amount <SOL each, default 1>]
 */
import {
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
} from "@solana/web3.js";
import {
  connection,
  guardDevnet,
  loadOrCreateKeypair,
  printBalances,
  solscanTxUrl,
  withTimeout,
} from "./common";

const TARGETS = [
  { env: "DEMO_A_SECRET", label: "A — Trader A (forecaster)" },
  { env: "DEMO_B_SECRET", label: "B — Trader B (follower)" },
  { env: "DEMO_C_SECRET", label: "C — Trader C (comparison)" },
] as const;

async function main() {
  guardDevnet();
  const conn = connection();
  const amountSol = Number(process.argv[process.argv.indexOf("--amount") + 1] ?? 1) || 1;
  const builder = loadOrCreateKeypair("BUILDER_WALLET_SECRET");
  console.log(`Builder: ${builder.publicKey.toBase58()}`);
  await printBalances(conn, builder.publicKey, "builder before");

  for (const { env, label } of TARGETS) {
    const kp = loadOrCreateKeypair(env);
    const dest = kp.publicKey;
    console.log(`\n${label} -> ${dest.toBase58()}`);
    const tx = new Transaction().add(
      SystemProgram.transfer({
        fromPubkey: builder.publicKey,
        toPubkey: dest,
        lamports: Math.round(amountSol * LAMPORTS_PER_SOL),
      }),
    );
    const signature = await withTimeout(
      conn.sendTransaction(tx, [builder], { skipPreflight: false }),
      60_000,
      "SOL transfer send",
    );
    await withTimeout(conn.confirmTransaction(signature, "confirmed"), 60_000, "SOL transfer confirm");
    console.log(`  sent ${amountSol} SOL — sig ${signature}`);
    console.log(`  Solscan: ${solscanTxUrl(signature)}`);
    await printBalances(conn, dest, "after");
  }

  await printBalances(conn, builder.publicKey, "builder after");
  console.log("\nDone.");
}

main().catch((e) => {
  console.error("fund-from-builder failed:", (e as Error).message);
  process.exit(1);
});
