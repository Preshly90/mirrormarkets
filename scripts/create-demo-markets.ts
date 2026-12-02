/**
 * scripts/create-demo-markets.ts — create the demo markets for the judge
 * walkthrough from the BUILDER wallet (BUILDER_WALLET_SECRET in .env.local;
 * generated + funded if missing). 6 short-duration Crypto markets
 * (300–900s) + 3 longer ones (24h), each seeded with 10 mUSDC of human-unit
 * liquidity via send.createMarket (human units — NOT micro-units).
 * Prints each marketId, PDA and signature with Solscan links, and appends
 * them to docs/TRACTION.md.
 *
 * Dev-only seeding for demo trading liquidity; the app offers only
 * /create-oracle for creation.
 *
 * Usage: npx tsx scripts/create-demo-markets.ts
 */
import { fundBurner, createBurnerClient, getBalances } from "../src/lib/predict/burner";
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  airdropSol,
  connection,
  guardDevnet,
  loadOrCreateKeypair,
  sleep,
  solscanTxUrl,
  withTimeout,
} from "./common";

const TRACTION_PATH = join(process.cwd(), "docs", "TRACTION.md");

const SHORT_MARKETS: { name: string; durationSecs: number; initialPriceBps: number }[] = [
  // Program enforces duration > 300s strictly (300s fails on clock skew —
  // probed 2026-12-02 via scripts/probe-duration.ts: 301s passes, 300s fails
  // with InvalidDuration 6012). 360s is the shortest safe duration.
  { name: "Will BTC close above $100k in the next 6 minutes?", durationSecs: 360, initialPriceBps: 5000 },
  { name: "Will SOL outperform BTC over the next 8 minutes?", durationSecs: 480, initialPriceBps: 4500 },
  { name: "Will ETH trade above $4,000 in the next 10 minutes?", durationSecs: 600, initialPriceBps: 5500 },
  { name: "Will BTC volatility spike in the next 11 minutes?", durationSecs: 660, initialPriceBps: 4000 },
  { name: "Will SOL close the next 13 minutes in the green?", durationSecs: 780, initialPriceBps: 6000 },
  { name: "Will the crypto fear index stay greedy for 16 minutes?", durationSecs: 960, initialPriceBps: 5000 },
];

const LONG_MARKETS: { name: string; durationSecs: number; initialPriceBps: number }[] = [
  { name: "Will BTC close above $110k tomorrow?", durationSecs: 86_400, initialPriceBps: 5000 },
  { name: "Will SOL flip ETH in market cap this week?", durationSecs: 86_400, initialPriceBps: 3000 },
  { name: "Will a spot crypto ETF see net inflows tomorrow?", durationSecs: 86_400, initialPriceBps: 6500 },
];

function appendTraction(lines: string): void {
  if (!existsSync(TRACTION_PATH)) {
    writeFileSync(
      TRACTION_PATH,
      "# MirrorMarkets — Traction (real devnet results only)\n\n" +
        "> Every number here comes from a real on-chain transaction on Solana Devnet. " +
        "No projected numbers are ever listed. All amounts are mock USDC (mUSDC), " +
        "which has no monetary value.\n\n",
    );
  }
  appendFileSync(TRACTION_PATH, lines);
}

async function main() {
  guardDevnet();
  const conn = connection();
  console.log("Creating demo markets on Solana Devnet…");
  const builder = loadOrCreateKeypair("BUILDER_WALLET_SECRET");
  console.log(`  builder: ${builder.publicKey.toBase58()}`);

  let balances = await getBalances(conn, builder.publicKey);
  console.log(`  before: SOL ${balances.sol}, mUSDC ${balances.usdc}`);
  const neededUsdc = (SHORT_MARKETS.length + LONG_MARKETS.length) * 10;
  if (balances.usdc < neededUsdc || balances.sol < 0.05) {
    let fund;
    try {
      fund = await withTimeout(fundBurner(conn, builder.publicKey), 90_000, "faucet");
    } catch (e) {
      console.log(`  faucet timed out: ${(e as Error).message}`);
      fund = { funded: false as const, reason: "faucet timed out" };
    }
    console.log(fund.funded ? `  faucet funded: ${fund.usdc} mUSDC + ${fund.sol} SOL` : `  faucet refused: ${fund.reason}`);
    if (balances.sol < 0.05) await airdropSol(conn, builder.publicKey, 0.5);
    balances = await getBalances(conn, builder.publicKey);
  }
  console.log(`  funded: SOL ${balances.sol}, mUSDC ${balances.usdc}`);
  if (balances.usdc < neededUsdc) {
    throw new Error(`Need ${neededUsdc} mUSDC of seed liquidity, have ${balances.usdc}. Faucet is 1 claim/hour — retry later.`);
  }

  const client = createBurnerClient(conn, builder);
  const created: { marketId: number; marketPda: string; signature: string; name: string; durationSecs: number }[] = [];
  for (const spec of [...SHORT_MARKETS, ...LONG_MARKETS]) {
    // send.createMarket takes HUMAN units for depositUsdc (10 = 10 mUSDC).
    const res = await client.send.createMarket({
      name: spec.name,
      durationSecs: spec.durationSecs,
      initialPriceBps: spec.initialPriceBps,
      depositUsdc: 10,
    });
    console.log(`  #${res.marketId} "${spec.name}" (${spec.durationSecs}s)`);
    console.log(`    PDA ${res.marketPda} — sig ${res.signature}`);
    console.log(`    Solscan: ${solscanTxUrl(res.signature)}`);
    created.push({ marketId: res.marketId, marketPda: res.marketPda, signature: res.signature, name: spec.name, durationSecs: spec.durationSecs });
    await sleep(1500); // be gentle with the public devnet RPC
  }

  appendTraction(
    `\n## Demo markets — ${new Date().toISOString()}\n\n` +
      `- Builder: \`${builder.publicKey.toBase58()}\`\n` +
      created
        .map(
          (c) =>
            `- Market #${c.marketId} "${c.name}" (${c.durationSecs}s) — PDA \`${c.marketPda}\` — [create tx](${solscanTxUrl(c.signature)})`,
        )
        .join("\n") +
      `\n- Seed liquidity: 10 mUSDC per market (${created.length * 10} mUSDC total)\n`,
  );
  console.log(`\nCreated ${created.length} markets. Appended to docs/TRACTION.md.`);
}

main().catch((e) => {
  console.error("create-demo-markets failed:", (e as Error).message);
  process.exit(1);
});
