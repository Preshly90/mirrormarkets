/**
 * scripts/create-oracle-video-market.ts — create ONE fresh oracle-settled
 * market for the MirrorMarkets demo video (1-hour duration, stays active
 * through the recording session), seeded with 10 mUSDC so the first swap
 * does not hit InsufficientLiquidity. Target 5% below the live SOL push
 * price, so the expected outcome is YES.
 *
 * Verifies the market is active via listMarkets and re-checks both the
 * create and the deposit signatures with getTransaction (err must be null).
 * Writes the market details to scripts/oracle-video-market.json and appends
 * them to docs/TRACTION.md.
 *
 * Devnet + mock USDC only.
 *
 * Usage: npx tsx scripts/create-oracle-video-market.ts
 */
import { AnchorProvider, Wallet } from "@anchor-lang/core";
import { PublicKey } from "@solana/web3.js";
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { connection, guardDevnet, loadKeypair, sleep, solscanTxUrl, withTimeout } from "./common";
import { createBurnerClient, getBalances } from "../src/lib/predict/burner";
import { getReadOnlyClient } from "../src/lib/predict/client";
import { listMarkets } from "../src/lib/predict/markets";
import { createOracleMarket, fetchPushFeedPrice, PYTH_FEEDS } from "../src/lib/predict/oracle";

const TRACTION_PATH = join(process.cwd(), "docs", "TRACTION.md");
const STATE_PATH = join(process.cwd(), "scripts", "oracle-video-market.json");
const DURATION_SECS = 3600; // 1 hour — stays active through recording
const SEED_MUSDC = 10;

async function main() {
  guardDevnet();
  const conn = connection();
  const builder = loadKeypair("BUILDER_WALLET_SECRET")!;
  if (builder.publicKey.toBase58() !== "FqbhAP1wSPRRtCpwrHYqcfGTkYdwUTt7kb2xytTNeGcZ") {
    throw new Error("Builder key mismatch.");
  }
  const provider = new AnchorProvider(conn, new Wallet(builder), { commitment: "confirmed" });

  const price = await fetchPushFeedPrice(conn, "SOL");
  if (!price) throw new Error("Could not read SOL push price");
  const solUsd = Number(price.priceRaw) * 10 ** price.expo;
  const target = Math.round(solUsd * 0.95 * 100) / 100; // 5% below -> expect YES
  console.log(`SOL/USD push: $${solUsd.toFixed(4)} | oracle target: $${target} (expect YES)`);

  const balances = await getBalances(conn, builder.publicKey);
  console.log(`  builder before: SOL ${balances.sol}, mUSDC ${balances.usdc}`);
  if (balances.usdc < SEED_MUSDC || balances.sol < 0.05) {
    throw new Error(`Builder underfunded for ${SEED_MUSDC} mUSDC seed + fees.`);
  }

  const created = await createOracleMarket(provider, {
    asset: "SOL", operator: "above", targetPriceUsd: target,
    name: `Will SOL/USD trade above $${target} at expiry?`,
    durationSecs: DURATION_SECS, initialPriceBps: 0,
    observationPolicy: "at_expiry", observationWindowSecs: 3600,
    maxStalenessSecs: 300, maxConfBps: 200, settleTimeoutSecs: 604800,
  });
  console.log(`  oracle market #${created.marketId} PDA ${created.marketPda}`);
  console.log(`    create sig ${created.signature} — ${solscanTxUrl(created.signature)}`);

  const createTx = await withTimeout(conn.getTransaction(created.signature, { commitment: "confirmed" }), 60_000, "create tx fetch");
  if (!createTx || createTx.meta?.err) throw new Error(`Create tx failed: ${JSON.stringify(createTx?.meta?.err)}`);
  console.log(`    create tx VERIFIED: slot ${createTx.slot}, err null`);

  // Seed: a fresh oracle market has zero reserves until seeded.
  const client = createBurnerClient(conn, builder);
  const depositSig = await client.send.depositLiquidity(new PublicKey(created.marketPda), SEED_MUSDC);
  console.log(`    deposit sig ${depositSig} — ${solscanTxUrl(depositSig)}`);
  const depTx = await withTimeout(conn.getTransaction(depositSig, { commitment: "confirmed" }), 60_000, "deposit tx fetch");
  if (!depTx || depTx.meta?.err) throw new Error(`Deposit tx failed: ${JSON.stringify(depTx?.meta?.err)}`);
  console.log(`    deposit tx VERIFIED: slot ${depTx.slot}, err null (${SEED_MUSDC} mUSDC seeded)`);

  await sleep(2000);
  const readOnly = getReadOnlyClient(conn);
  const markets = await listMarkets(readOnly);
  const m = markets.find((x) => x.pda.toBase58() === created.marketPda);
  if (!m) throw new Error(`Market #${created.marketId} not found via listMarkets after creation.`);
  if (m.status !== "active") throw new Error(`Market #${created.marketId} status is ${m.status}, expected active.`);
  console.log(`    listable: status ${m.status}, YES ${Math.round(m.yesPrice * 100)}%, secondsLeft ${m.state.secondsLeft}`);

  const expiryUnix = Math.floor(Date.now() / 1000) + DURATION_SECS;
  const state = {
    createdAt: new Date().toISOString(),
    solPriceAtCreation: solUsd,
    targetUsd: target,
    expectedOutcome: "yes",
    feedId: PYTH_FEEDS.SOL.feedId,
    market: {
      marketId: created.marketId,
      marketPda: created.marketPda,
      configPda: created.configPda,
      authorityPda: created.authorityPda,
      createSignature: created.signature,
      depositSignature: depositSig,
      seedMusdc: SEED_MUSDC,
      durationSecs: DURATION_SECS,
      expiryUnix,
      expiryIso: new Date(expiryUnix * 1000).toISOString(),
    },
  };
  writeFileSync(STATE_PATH, JSON.stringify(state, null, 2) + "\n");
  console.log(`Wrote state to scripts/oracle-video-market.json`);

  appendFileSync(TRACTION_PATH,
    `\n## Video oracle market — ${new Date().toISOString()}\n\n` +
      `- Market #${created.marketId} "Will SOL/USD trade above $${target} at expiry?" (oracle-settled, 1h)\n` +
      `- PDA \`${created.marketPda}\`, create sig \`${created.signature}\`, deposit sig \`${depositSig}\` (${SEED_MUSDC} mUSDC seed)\n` +
      `- SOL/USD push at creation: $${solUsd.toFixed(4)}, target $${target}, expected outcome YES\n` +
      `- Expiry: ${new Date(expiryUnix * 1000).toISOString()}\n`,
  );
  console.log("Appended to docs/TRACTION.md");
}
main().catch((e) => { console.error("create-oracle-video-market failed:", e.message); process.exit(1); });
