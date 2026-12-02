/**
 * scripts/fund-demo-wallets.ts — prepare the three demo wallets (A forecaster,
 * B follower, C comparison). Generates (or loads from .env.local) keypairs
 * DEMO_A_SECRET / DEMO_B_SECRET / DEMO_C_SECRET, funds each via the pm-AMM
 * faucet (role: player, 1,000 mUSDC + devnet SOL) and tops up SOL by airdrop
 * if needed. Prints public addresses + balances only — never secrets.
 *
 * Usage: npx tsx scripts/fund-demo-wallets.ts
 */
import { fundBurner, LOW } from "../src/lib/predict/burner";
import {
  airdropSol,
  connection,
  guardDevnet,
  loadOrCreateKeypair,
  printBalances,
  withTimeout,
} from "./common";

const DEMO_WALLETS = [
  { env: "DEMO_A_SECRET", label: "A — Trader A (forecaster)" },
  { env: "DEMO_B_SECRET", label: "B — Trader B (follower)" },
  { env: "DEMO_C_SECRET", label: "C — Trader C (comparison)" },
] as const;

async function main() {
  guardDevnet();
  const conn = connection();
  console.log("Funding demo wallets on Solana Devnet…");
  for (const { env, label } of DEMO_WALLETS) {
    console.log(`\n${label}`);
    const kp = loadOrCreateKeypair(env);
    let balances = await printBalances(conn, kp.publicKey, "before");
    if (balances.sol < LOW.sol || balances.usdc < LOW.usdc) {
      let fund;
      try {
        fund = await withTimeout(fundBurner(conn, kp.publicKey), 90_000, "faucet");
      } catch (e) {
        console.log(`  faucet timed out: ${(e as Error).message}`);
        fund = { funded: false as const, reason: "faucet timed out" };
      }
      if (fund.funded) {
        console.log(`  faucet funded: ${fund.usdc} mUSDC + ${fund.sol} SOL (sig ${fund.signature})`);
      } else {
        console.log(`  faucet refused: ${fund.reason}`);
      }
      balances = await printBalances(conn, kp.publicKey, "after faucet");
    }
    if (balances.sol < 0.02) {
      console.log("  topping up SOL via devnet airdrop…");
      try {
        await withTimeout(airdropSol(conn, kp.publicKey, 0.1), 90_000, "SOL airdrop");
      } catch (e) {
        console.log(`  airdrop timed out: ${(e as Error).message}`);
      }
      balances = await printBalances(conn, kp.publicKey, "after airdrop");
    }
    if (balances.sol < LOW.sol || balances.usdc < LOW.usdc) {
      console.log("  WARNING: wallet still below LOW thresholds — retry later (faucet is 1 claim/hour).");
    }
  }
  console.log("\nDone. Addresses (public only) are in .env.local as DEMO_*_SECRET.");
}

main().catch((e) => {
  console.error("fund-demo-wallets failed:", (e as Error).message);
  process.exit(1);
});
