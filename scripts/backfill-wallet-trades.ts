/**
 * Backfill operator script — READ-ONLY against the chain, prints SQL.
 *
 * Scans a wallet's recent signatures on devnet, decodes every PREDICT swap
 * instruction with the official pm-AMM IDL, verifies each swap with the
 * repo's own transaction verifier (`src/lib/predict/verify.ts` — the same
 * verifier POST /api/trades/record uses), and prints the exact SQL to
 * record the verified trades through the atomic `public.record_trade` RPC
 * (migration 0007) plus the prerequisite profile/market upserts (the same
 * rows the record route writes first).
 *
 * It writes NOTHING itself: run the printed SQL through the Supabase
 * query helper (run_query.py) after reviewing it. Amounts come only from
 * verified on-chain deltas — never from a client claim or a guess.
 * Idempotent: record_trade returns the existing row for a signature that
 * is already recorded, so re-running the SQL is safe.
 *
 * Usage:
 *   npx tsx scripts/backfill-wallet-trades.ts <walletAddress> [limit]
 */
import { Connection, PublicKey } from "@solana/web3.js";
import { deriveMarketPda, type SwapDirection } from "@pm-amm/sdk";
import { PROGRAM_ID } from "../src/lib/predict/constants";
import { verifyTransaction } from "../src/lib/predict/verify";
import { getReadOnlyClient } from "../src/lib/predict/client";
import { walletUuid } from "../src/lib/supabase/server";
import { categorizeMarket } from "../src/lib/predict/markets";
import {
  decodeSwapFromTransaction,
  priceBpsForTrade,
  sideForDirection,
} from "../src/lib/predict/backfill";

function sqlStr(s: string): string {
  return `'${s.replace(/'/g, "''")}'`;
}

async function main() {
  const walletAddress = process.argv[2];
  const limit = Number(process.argv[3] ?? 100);
  if (!walletAddress) {
    console.error("Usage: npx tsx scripts/backfill-wallet-trades.ts <walletAddress> [limit]");
    process.exit(2);
  }
  const conn = new Connection("https://api.devnet.solana.com", "confirmed");
  const client = getReadOnlyClient(conn);
  const walletId = walletUuid(walletAddress);
  console.log(`-- wallet ${walletAddress} uuid ${walletId}`);
  console.log(
    `-- prerequisite: profile row (idempotent)\n` +
      `insert into public.profiles (id, wallet_address) values (${sqlStr(walletId)}, ${sqlStr(walletAddress)}) on conflict (id) do nothing;`,
  );

  const sigs = await conn.getSignaturesForAddress(new PublicKey(walletAddress), { limit });
  console.log(`-- ${sigs.length} recent signatures scanned (limit ${limit})`);

  const verified: {
    signature: string;
    slot: number;
    marketId: number;
    side: "yes" | "no";
    direction: string;
    amountMicro: number;
    outputMicro: number;
    priceBps: number | null;
    marketName: string;
    marketPda: string;
    authority: string;
    endTs: number;
    resolved: boolean;
    winningSide: number;
  }[] = [];

  for (const s of sigs) {
    if (s.err) {
      console.log(`-- skip ${s.signature}: failed on-chain (${JSON.stringify(s.err)})`);
      continue;
    }
    const tx = await conn.getParsedTransaction(s.signature, {
      commitment: "confirmed",
      maxSupportedTransactionVersion: 0,
    });
    if (!tx) {
      console.log(`-- skip ${s.signature}: not found on RPC`);
      continue;
    }
    const decoded = decodeSwapFromTransaction(tx);
    if (!decoded.ok) {
      console.log(`-- skip ${s.signature}: ${decoded.reason}`);
      continue;
    }
    const swaps = [decoded.swap];
    const swap = swaps[0];
    // Market account -> marketId, name, authority, end/resolution state.
    let marketPda: PublicKey;
    try {
      marketPda = new PublicKey(swap.marketPda);
    } catch {
      console.log(`-- skip ${s.signature}: bad market PDA ${swap.marketPda}`);
      continue;
    }
    const account = await client.fetchMarket(marketPda).catch(() => null);
    if (!account) {
      console.log(`-- skip ${s.signature}: market account ${swap.marketPda} not found on-chain`);
      continue;
    }
    const marketId = account.marketId.toNumber();
    // Sanity: the PDA must be the one derived from this marketId.
    if (deriveMarketPda(PROGRAM_ID, marketId).toBase58() !== swap.marketPda) {
      console.log(`-- skip ${s.signature}: market PDA does not match derived PDA for marketId ${marketId}`);
      continue;
    }
    const side = sideForDirection(swap.direction);
    if (!side) {
      console.log(`-- skip ${s.signature}: unknown direction ${swap.direction}`);
      continue;
    }
    if (swap.amountIn <= BigInt(0) || swap.amountIn > BigInt(Number.MAX_SAFE_INTEGER)) {
      console.log(`-- skip ${s.signature}: amount_in out of safe range`);
      continue;
    }
    const amountMicro = Number(swap.amountIn);
    // The Phase 1 verifier: proves operation/market/direction/amounts and
    // returns the ACTUAL on-chain deltas. Nothing is emitted on failure.
    const verification = await verifyTransaction(conn, s.signature, {
      expectedSigner: walletAddress,
      expected: { operation: "swap", marketId, side, direction: swap.direction as SwapDirection, amountMicro },
    });
    if (!verification.ok || !verification.swap) {
      console.log(`-- skip ${s.signature}: verification failed: ${verification.error}`);
      continue;
    }
    if (verification.swap.inputMicro !== amountMicro) {
      console.log(`-- skip ${s.signature}: verified input ${verification.swap.inputMicro} != amount_in ${amountMicro}`);
      continue;
    }
    const outputMicro = verification.swap.outputMicro;
    const priceBps = priceBpsForTrade(swap.direction, amountMicro, outputMicro);
    const name = new TextDecoder().decode(new Uint8Array(account.name)).replace(/\0/g, "").trim();
    verified.push({
      signature: s.signature,
      slot: tx.slot,
      marketId,
      side,
      direction: swap.direction,
      amountMicro,
      outputMicro,
      priceBps,
      marketName: name,
      marketPda: swap.marketPda,
      authority: account.authority.toBase58(),
      endTs: account.endTs.toNumber(),
      resolved: account.resolved,
      winningSide: account.winningSide,
    });
    console.log(
      `-- VERIFIED ${s.signature} market=${marketId} (${name}) ${swap.direction} in=${amountMicro} out=${outputMicro} priceBps=${priceBps} slot=${tx.slot}`,
    );
  }

  // Market upserts (same fields the record route writes), then the atomic
  // record_trade calls. All statements are idempotent.
  for (const v of verified) {
    const endIso = new Date(v.endTs * 1000).toISOString();
    console.log(
      `\n-- market ${v.marketId} (${v.marketName})\n` +
        `insert into public.markets (market_id, market_pda, name, authority, category, end_ts, resolved, winning_side) values ` +
        `(${v.marketId}, ${sqlStr(v.marketPda)}, ${sqlStr(v.marketName)}, ${sqlStr(v.authority)}, ${sqlStr(categorizeMarket(v.marketName))}, ${sqlStr(endIso)}, ${v.resolved}, ${v.winningSide}) ` +
        `on conflict (market_id) do update set market_pda = excluded.market_pda, name = excluded.name, authority = excluded.authority, end_ts = excluded.end_ts, resolved = excluded.resolved, winning_side = excluded.winning_side;`,
    );
  }
  for (const v of verified) {
    console.log(
      `\n-- trade ${v.signature} (${v.direction} ${v.amountMicro} -> ${v.outputMicro})\n` +
        `select record_trade(${sqlStr(v.signature)}, ${sqlStr(walletId)}, ${sqlStr(walletAddress)}, ${v.marketId}, ${sqlStr(v.side)}, ${sqlStr(v.direction)}, ${v.amountMicro}, ${v.outputMicro}, NULL, ${v.priceBps ?? "NULL"}, ${v.slot}, false, NULL, NULL);`,
    );
  }

  console.log(`\n-- SUMMARY: ${verified.length} verified swap(s), ${sigs.length} signature(s) scanned`);
  console.log(JSON.stringify({ wallet: walletAddress, walletId, verified: verified.map((v) => ({ ...v, marketName: v.marketName })) }, null, 2));
}

main().catch((e) => {
  console.error("FAILED:", e);
  process.exit(1);
});
