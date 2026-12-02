/**
 * scripts/resolve-and-claim.ts — resolve demo markets and claim winnings.
 * Waits for each market to expire, resolves it (builder = market creator,
 * resolution is creator-controlled by design), then the position holders
 * claim their winnings (1 mUSDC per winning YES/NO token).
 *
 * Usage:
 *   npx tsx scripts/resolve-and-claim.ts --pda <marketPda> --side yes|no \
 *     [--extra-pda <marketPda> --extra-side yes|no]
 * The --extra market is resolved without claims (no demo positions in it).
 */
import { PublicKey } from "@solana/web3.js";
import { createBurnerClient, getBalances } from "../src/lib/predict/burner";
import { getReadOnlyClient } from "../src/lib/predict/client";
import { listMarkets } from "../src/lib/predict/markets";
import { verifyTransaction } from "../src/lib/predict/verify";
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

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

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

async function waitForExpiry(
  conn: ReturnType<typeof connection>,
  pda: PublicKey,
  timeoutMs = 20 * 60_000,
): Promise<void> {
  const readOnly = getReadOnlyClient(conn);
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const markets = await listMarkets(readOnly);
    const m = markets.find((x) => x.pda.equals(pda));
    if (!m) throw new Error(`Market ${pda.toBase58()} not found on-chain.`);
    if (m.status !== "active") {
      console.log(`  market #${m.marketId} is ${m.status} — proceeding.`);
      return;
    }
    if (Date.now() > deadline) throw new Error(`Timed out waiting for market #${m.marketId} to expire.`);
    console.log(`  market #${m.marketId} expires in ${m.state.secondsLeft}s — waiting…`);
    await sleep(15000);
  }
}

async function main() {
  guardDevnet();
  const conn = connection();
  const pdaArg = arg("--pda");
  const side = arg("--side");
  if (!pdaArg || (side !== "yes" && side !== "no")) {
    throw new Error("Usage: --pda <marketPda> --side yes|no [--extra-pda <pda> --extra-side yes|no]");
  }
  const pda = new PublicKey(pdaArg);
  const extraPdaArg = arg("--extra-pda");
  const extraSide = arg("--extra-side") as "yes" | "no" | undefined;
  const extraPda = extraPdaArg ? new PublicKey(extraPdaArg) : null;
  if (extraPda && extraSide !== "yes" && extraSide !== "no") {
    throw new Error("--extra-side must be yes|no when --extra-pda is given.");
  }

  const builder = loadOrCreateKeypair("BUILDER_WALLET_SECRET");
  const traderA = loadOrCreateKeypair("DEMO_A_SECRET");
  const traderB = loadOrCreateKeypair("DEMO_B_SECRET");
  const builderClient = createBurnerClient(conn, builder);

  console.log(`Resolving market ${pda.toBase58()} -> ${side.toUpperCase()} (creator: builder)…`);
  await waitForExpiry(conn, pda);

  let resolveSig: string;
  try {
    resolveSig = await builderClient.send.resolveMarket(pda, side);
  } catch (e) {
    // Some program versions need an explicit accrue before resolving.
    console.log(`  resolve failed (${(e as Error).message.slice(0, 160)}) — trying accrue first, then resolve again…`);
    await builderClient.send.accrue(pda);
    resolveSig = await builderClient.send.resolveMarket(pda, side);
  }
  console.log(`  resolved — sig ${resolveSig}`);
  console.log(`  Solscan: ${solscanTxUrl(resolveSig)}`);
  await withTimeout(conn.confirmTransaction(resolveSig, "confirmed"), 60_000, "resolve confirmation");
  const verifyResolve = await verifyTransaction(conn, resolveSig, { expectedSigner: builder.publicKey.toBase58() });
  if (!verifyResolve.ok) throw new Error(`Resolve verification failed: ${verifyResolve.error}`);
  console.log(`  resolve VERIFIED on-chain (slot ${verifyResolve.slot}).`);

  // Claims (1 mUSDC per winning token) for A and B.
  const beforeA = await getBalances(conn, traderA.publicKey);
  const beforeB = await getBalances(conn, traderB.publicKey);
  const claims: { who: string; sig: string; slot: number }[] = [];
  for (const [kp, who] of [
    [traderA, "A"],
    [traderB, "B"],
  ] as const) {
    const client = createBurnerClient(conn, kp);
    const sig = await client.send.claimWinnings(pda);
    console.log(`  ${who} claim sent: ${sig}`);
    console.log(`  Solscan: ${solscanTxUrl(sig)}`);
    await withTimeout(conn.confirmTransaction(sig, "confirmed"), 60_000, `${who} claim confirmation`);
    const v = await verifyTransaction(conn, sig, { expectedSigner: kp.publicKey.toBase58() });
    if (!v.ok) throw new Error(`${who} claim verification failed: ${v.error}`);
    console.log(`  ${who} claim VERIFIED on-chain (slot ${v.slot}).`);
    claims.push({ who, sig, slot: v.slot ?? 0 });
  }
  const afterA = await getBalances(conn, traderA.publicKey);
  const afterB = await getBalances(conn, traderB.publicKey);
  console.log(`  A mUSDC: ${beforeA.usdc} -> ${afterA.usdc} (claimed ${(afterA.usdc - beforeA.usdc).toFixed(4)})`);
  console.log(`  B mUSDC: ${beforeB.usdc} -> ${afterB.usdc} (claimed ${(afterB.usdc - beforeB.usdc).toFixed(4)})`);

  let extraLines = "";
  if (extraPda && extraSide) {
    console.log(`\nResolving extra market ${extraPda.toBase58()} -> ${extraSide.toUpperCase()}…`);
    await waitForExpiry(conn, extraPda);
    let extraSig: string;
    try {
      extraSig = await builderClient.send.resolveMarket(extraPda, extraSide);
    } catch (e) {
      console.log(`  resolve failed (${(e as Error).message.slice(0, 160)}) — trying accrue first…`);
      await builderClient.send.accrue(extraPda);
      extraSig = await builderClient.send.resolveMarket(extraPda, extraSide);
    }
    console.log(`  resolved — sig ${extraSig}`);
    console.log(`  Solscan: ${solscanTxUrl(extraSig)}`);
    await withTimeout(conn.confirmTransaction(extraSig, "confirmed"), 60_000, "extra resolve confirmation");
    const v = await verifyTransaction(conn, extraSig, { expectedSigner: builder.publicKey.toBase58() });
    if (!v.ok) throw new Error(`Extra resolve verification failed: ${v.error}`);
    console.log(`  extra resolve VERIFIED on-chain (slot ${v.slot}).`);
    extraLines =
      `- Extra market \`${extraPda.toBase58()}\` resolved ${extraSide.toUpperCase()} (no demo positions) — signature \`${extraSig}\` — [Solscan](${solscanTxUrl(extraSig)}) — verified slot ${v.slot}\n`;
  }

  appendTraction(
    `\n## Resolution + claims — ${new Date().toISOString()}\n\n` +
      `- Market \`${pda.toBase58()}\` resolved ${side.toUpperCase()} by the creator (builder) — signature \`${resolveSig}\` — [Solscan](${solscanTxUrl(resolveSig)}) — verified slot ${verifyResolve.slot}\n` +
      claims
        .map(
          (c) =>
            `- Trader ${c.who} claimed winnings — signature \`${c.sig}\` — [Solscan](${solscanTxUrl(c.sig)}) — verified slot ${c.slot}`,
        )
        .join("\n") +
      `\n- Trader A mUSDC ${beforeA.usdc} -> ${afterA.usdc} (claimed ${(afterA.usdc - beforeA.usdc).toFixed(4)}); Trader B mUSDC ${beforeB.usdc} -> ${afterB.usdc} (claimed ${(afterB.usdc - beforeB.usdc).toFixed(4)}). 1 mUSDC per winning token.\n` +
      extraLines,
  );
  console.log("\nAppended to docs/TRACTION.md.");
}

main().catch((e) => {
  console.error("resolve-and-claim failed:", (e as Error).message);
  process.exit(1);
});
