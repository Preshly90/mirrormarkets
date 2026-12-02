/**
 * scripts/rehearse-swap.ts — the acceptance test for the PREDICT integration.
 * Funds a fresh builder wallet, fetches LIVE devnet markets, picks a live
 * active market, gets a FRESH quote via getTradeQuote (official quoteSwap),
 * executes a REAL devnet swap (send.swap, raw micro-units + minOutput),
 * waits for confirmation, verifies with verifyTransaction, prints the
 * signature + Solscan link, and appends the result to docs/TRACTION.md.
 *
 * Usage: npx tsx scripts/rehearse-swap.ts [--amount <human mUSDC, default 1>]
 */
import { fundBurner, createBurnerClient, getBalances } from "../src/lib/predict/burner";
import { getReadOnlyClient } from "../src/lib/predict/client";
import { listMarkets } from "../src/lib/predict/markets";
import { getTradeQuote } from "../src/lib/predict/quotes";
import { verifyTransaction } from "../src/lib/predict/verify";
import { human, micro, toMicro } from "../src/lib/predict/units";
import { Keypair } from "@solana/web3.js";
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  airdropSol,
  connection,
  guardDevnet,
  sleep,
  solscanTxUrl,
  withTimeout,
} from "./common";

const TRACTION_PATH = join(process.cwd(), "docs", "TRACTION.md");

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
  const amountHuman = Number(process.argv[process.argv.indexOf("--amount") + 1] ?? 1) || 1;
  const amountMicro = toMicro(human(amountHuman));
  console.log(`Rehearsing a REAL devnet swap of ${amountHuman} mUSDC (${amountMicro} micro)…`);

  // 1. Fresh wallet + funding.
  const kp = Keypair.generate();
  console.log(`  trader: ${kp.publicKey.toBase58()}`);
  let balances = await getBalances(conn, kp.publicKey);
  console.log(`  before: SOL ${balances.sol}, mUSDC ${balances.usdc}`);
  if (balances.usdc < amountHuman || balances.sol < 0.003) {
    let fund;
    try {
      fund = await withTimeout(fundBurner(conn, kp.publicKey), 90_000, "faucet");
    } catch (e) {
      throw new Error(`Faucet timed out: ${(e as Error).message}`);
    }
    if (!fund.funded) {
      console.log(`  faucet refused (${fund.reason}) — trying SOL airdrop, then faucet again…`);
      await airdropSol(conn, kp.publicKey, 0.1);
      let retry;
      try {
        retry = await withTimeout(fundBurner(conn, kp.publicKey), 90_000, "faucet retry");
      } catch (e) {
        throw new Error(`Faucet retry timed out: ${(e as Error).message}`);
      }
      if (!retry.funded) throw new Error(`Faucet refused twice: ${retry.reason}`);
      console.log(`  faucet funded: ${retry.usdc} mUSDC + ${retry.sol} SOL`);
    } else {
      console.log(`  faucet funded: ${fund.usdc} mUSDC + ${fund.sol} SOL`);
    }
    balances = await getBalances(conn, kp.publicKey);
  }
  console.log(`  funded: SOL ${balances.sol}, mUSDC ${balances.usdc}`);
  if (balances.usdc < amountHuman) throw new Error("Not enough mUSDC after funding.");
  if (balances.sol < 0.003) {
    await airdropSol(conn, kp.publicKey, 0.1);
    balances = await getBalances(conn, kp.publicKey);
    if (balances.sol < 0.003) throw new Error("Not enough SOL for fees after funding.");
  }

  // 2. Live markets (one batched call) — pick the first active one.
  const readOnly = getReadOnlyClient(conn);
  const markets = await listMarkets(readOnly);
  const active = markets.filter((m) => m.status === "active");
  console.log(`  markets on-chain: ${markets.length} total, ${active.length} active`);
  if (active.length === 0) throw new Error("No active market on devnet — create one first (scripts/create-demo-markets.ts).");
  const market = active[0];
  console.log(`  market #${market.marketId}: "${market.name}" (YES ${Math.round(market.yesPrice * 100)}%, ends in ${market.state.secondsLeft}s)`);

  // 3. Fresh quote via the official helper, then a REAL swap (raw micro-units).
  const quote = getTradeQuote(market.account, "usdcToYes", micro(amountMicro));
  console.log(
    `  quote: in ${amountMicro} micro, out ${quote.outMicro} micro, fee ${quote.feeMicro} micro, minOut ${quote.minOutMicro}`,
  );
  const client = createBurnerClient(conn, kp);
  const signature = await client.send.swap(
    market.pda,
    "usdcToYes",
    amountMicro,
    quote.minOutMicro,
  );
  console.log(`  swap sent: ${signature}`);
  console.log(`  Solscan: ${solscanTxUrl(signature)}`);

  // 4. Confirm + verify on-chain.
  await withTimeout(conn.confirmTransaction(signature, "confirmed"), 60_000, "swap confirmation");
  await sleep(1000);
  const verification = await verifyTransaction(conn, signature, {
    expectedSigner: kp.publicKey.toBase58(),
  });
  if (!verification.ok) throw new Error(`Verification failed: ${verification.error}`);
  console.log(`  VERIFIED on-chain (slot ${verification.slot}).`);

  const after = await getBalances(conn, kp.publicKey);
  console.log(`  after: SOL ${after.sol}, mUSDC ${after.usdc}`);

  appendTraction(
    `\n## Rehearsal — ${new Date().toISOString()}\n\n` +
      `- Swap: ${amountHuman} mUSDC usdcToYes on market #${market.marketId} "${market.name}"\n` +
      `- Expected out: ${quote.outMicro} micro YES tokens (fee ${quote.feeMicro} micro)\n` +
      `- Signature: \`${signature}\` — [Solscan](${solscanTxUrl(signature)})\n` +
      `- Trader: \`${kp.publicKey.toBase58()}\` (fresh burner wallet, devnet only)\n` +
      `- Verified: confirmed, slot ${verification.slot}, invokes the pm-AMM program\n`,
  );
  console.log(`\nREAL devnet swap signature: ${signature}`);
  console.log(`Solscan: ${solscanTxUrl(signature)}`);
  console.log("Appended to docs/TRACTION.md.");
}

main().catch((e) => {
  console.error("rehearse-swap failed:", (e as Error).message);
  process.exit(1);
});
