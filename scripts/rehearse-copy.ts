/**
 * scripts/rehearse-copy.ts — the acceptance test for the copy-trading demo.
 * Trader A (forecaster) buys YES with 5 mUSDC on the shortest-lived demo
 * market; Trader B (follower) copies at the canonical 50% ratio = 2.5 mUSDC
 * (within the 5 mUSDC max/trade and 25 mUSDC max exposure). Each trade gets
 * its own FRESH quote via getTradeQuote (official quoteSwap) right before
 * sending — never hand-rolled quotes from stale reserves. Both swaps are
 * verified on-chain and appended to docs/TRACTION.md.
 *
 * Usage: npx tsx scripts/rehearse-copy.ts
 */
import { fundBurner, createBurnerClient, getBalances } from "../src/lib/predict/burner";
import { getReadOnlyClient } from "../src/lib/predict/client";
import { listMarkets } from "../src/lib/predict/markets";
import { getTradeQuote } from "../src/lib/predict/quotes";
import { verifyTransaction } from "../src/lib/predict/verify";
import { human, micro, toMicro } from "../src/lib/predict/units";
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  connection,
  guardDevnet,
  loadOrCreateKeypair,
  sleep,
  solscanTxUrl,
  withTimeout,
} from "./common";

const TRACTION_PATH = join(process.cwd(), "docs", "TRACTION.md");

// Canonical demo copy preset (src/lib/predict/constants.ts DEMO_COPY_PRESET).
const LEADER_AMOUNT_HUMAN = 5; // mUSDC Trader A buys
const COPY_RATIO = 0.5; // 50%
const COPY_AMOUNT_HUMAN = LEADER_AMOUNT_HUMAN * COPY_RATIO; // 2.5 mUSDC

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
  const traderA = loadOrCreateKeypair("DEMO_A_SECRET");
  const traderB = loadOrCreateKeypair("DEMO_B_SECRET");
  const builder = loadOrCreateKeypair("BUILDER_WALLET_SECRET");
  console.log(`Trader A (leader): ${traderA.publicKey.toBase58()}`);
  console.log(`Trader B (follower): ${traderB.publicKey.toBase58()}`);

  for (const [kp, label] of [
    [traderA, "A"],
    [traderB, "B"],
  ] as const) {
    const b = await getBalances(conn, kp.publicKey);
    console.log(`  ${label} before: SOL ${b.sol}, mUSDC ${b.usdc}`);
    if (b.sol < 0.01 || b.usdc < LEADER_AMOUNT_HUMAN) {
      throw new Error(`Trader ${label} is not funded (need >=0.01 SOL + ${LEADER_AMOUNT_HUMAN} mUSDC). Run scripts/fund-from-builder.ts first.`);
    }
  }

  // Pick the shortest-lived ACTIVE market created by the builder.
  const readOnly = getReadOnlyClient(conn);
  const markets = await listMarkets(readOnly);
  const ours = markets.filter(
    (m) => m.status === "active" && m.authority === builder.publicKey.toBase58(),
  );
  if (ours.length === 0) throw new Error("No active builder market on devnet — run scripts/create-demo-markets.ts first.");
  const market = ours[0]; // soonest expiry first
  console.log(
    `  market #${market.marketId}: "${market.name}" (YES ${Math.round(market.yesPrice * 100)}%, ends in ${market.state.secondsLeft}s)`,
  );
  if (market.state.secondsLeft < 120) {
    throw new Error(`Market #${market.marketId} expires in ${market.state.secondsLeft}s — too soon for a safe rehearsal. Create fresh markets first.`);
  }

  // 1. Trader A buys YES with 5 mUSDC (fresh quote, official helper).
  const amountMicroA = toMicro(human(LEADER_AMOUNT_HUMAN));
  const quoteA = getTradeQuote(market.account, "usdcToYes", micro(amountMicroA));
  console.log(
    `  A quote: in ${amountMicroA} micro, out ${quoteA.outMicro} micro YES, fee ${quoteA.feeMicro} micro, minOut ${quoteA.minOutMicro}`,
  );
  const clientA = createBurnerClient(conn, traderA);
  const sigA = await clientA.send.swap(market.pda, "usdcToYes", amountMicroA, quoteA.minOutMicro);
  console.log(`  A swap sent: ${sigA}`);
  console.log(`  Solscan: ${solscanTxUrl(sigA)}`);
  await withTimeout(conn.confirmTransaction(sigA, "confirmed"), 60_000, "A swap confirmation");
  await sleep(1000);
  const verifyA = await verifyTransaction(conn, sigA, { expectedSigner: traderA.publicKey.toBase58() });
  if (!verifyA.ok) throw new Error(`A swap verification failed: ${verifyA.error}`);
  console.log(`  A VERIFIED on-chain (slot ${verifyA.slot}).`);

  // 2. Trader B copies at 50% = 2.5 mUSDC — fresh market state + fresh quote.
  const fresh = await listMarkets(readOnly);
  // Compare by PDA: MarketView.marketId is a BN at runtime (SDK type Bn),
  // so === on marketId compares object references and always fails.
  const freshMarket = fresh.find((m) => m.pda.equals(market.pda));
  if (!freshMarket || freshMarket.status !== "active") throw new Error("Market is no longer active before the copy trade.");
  const amountMicroB = toMicro(human(COPY_AMOUNT_HUMAN));
  const quoteB = getTradeQuote(freshMarket.account, "usdcToYes", micro(amountMicroB));
  console.log(
    `  B quote (fresh): in ${amountMicroB} micro, out ${quoteB.outMicro} micro YES, fee ${quoteB.feeMicro} micro, minOut ${quoteB.minOutMicro}`,
  );
  const clientB = createBurnerClient(conn, traderB);
  const sigB = await clientB.send.swap(freshMarket.pda, "usdcToYes", amountMicroB, quoteB.minOutMicro);
  console.log(`  B copy sent: ${sigB}`);
  console.log(`  Solscan: ${solscanTxUrl(sigB)}`);
  await withTimeout(conn.confirmTransaction(sigB, "confirmed"), 60_000, "B swap confirmation");
  await sleep(1000);
  const verifyB = await verifyTransaction(conn, sigB, { expectedSigner: traderB.publicKey.toBase58() });
  if (!verifyB.ok) throw new Error(`B copy verification failed: ${verifyB.error}`);
  console.log(`  B VERIFIED on-chain (slot ${verifyB.slot}).`);

  const afterA = await getBalances(conn, traderA.publicKey);
  const afterB = await getBalances(conn, traderB.publicKey);
  console.log(`  A after: SOL ${afterA.sol}, mUSDC ${afterA.usdc}`);
  console.log(`  B after: SOL ${afterB.sol}, mUSDC ${afterB.usdc}`);

  appendTraction(
    `\n## Copy rehearsal — ${new Date().toISOString()}\n\n` +
      `- Market #${market.marketId} "${market.name}" (PDA \`${market.pda.toBase58()}\`)\n` +
      `- Trader A (leader) bought YES with ${LEADER_AMOUNT_HUMAN} mUSDC — expected out ${quoteA.outMicro} micro YES (fee ${quoteA.feeMicro} micro) — signature \`${sigA}\` — [Solscan](${solscanTxUrl(sigA)}) — verified slot ${verifyA.slot}\n` +
      `- Trader B (follower) COPIED at 50% = ${COPY_AMOUNT_HUMAN} mUSDC (max/trade 5 mUSDC, max exposure 25 mUSDC) — expected out ${quoteB.outMicro} micro YES (fee ${quoteB.feeMicro} micro) — signature \`${sigB}\` — [Solscan](${solscanTxUrl(sigB)}) — verified slot ${verifyB.slot}\n` +
      `- Each trade used its own fresh quote (official quoteSwap helper) immediately before sending; both signatures verified on-chain with the follower's own signature on the copy.\n`,
  );
  console.log(`\nA swap: ${sigA}`);
  console.log(`B copy: ${sigB}`);
  console.log("Appended to docs/TRACTION.md.");
}

main().catch((e) => {
  console.error("rehearse-copy failed:", (e as Error).message);
  process.exit(1);
});
