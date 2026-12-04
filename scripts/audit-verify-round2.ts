/**
 * scripts/audit-verify-round2.ts — follow-up to audit-verify-round.ts.
 *
 * Round 1 finding: the Supabase anon key has NO SELECT policy on
 * copy_events, so anon REST reads of that table always return [] — the
 * round-1 item-4/5 "FAIL"s were verification-method artifacts, not app
 * failures. This round verifies copy events through the app's own
 * GET /api/copy/opportunities (service-role server-side, status filter).
 *
 * Re-runs item 4 (full copy flow) on a fresh 360s market, re-checks the
 * item-5 event is still pending, and re-runs item 9 (idempotency) against
 * the new item-4 trade/event. Devnet + mock USDC only.
 *
 * Usage: npx tsx scripts/audit-verify-round2.ts
 */
import { PublicKey } from "@solana/web3.js";
import { createBurnerClient, getBalances } from "../src/lib/predict/burner";
import { getReadOnlyClient } from "../src/lib/predict/client";
import { listMarkets, type MarketView } from "../src/lib/predict/markets";
import { getTradeQuote } from "../src/lib/predict/quotes";
import { verifyTransaction } from "../src/lib/predict/verify";
import { micro } from "../src/lib/predict/units";
import { siwsMessage } from "../src/lib/auth/siws";
import nacl from "tweetnacl";
import {
  connection,
  guardDevnet,
  loadOrCreateKeypair,
  solscanTxUrl,
  withTimeout,
} from "./common";

const APP = "https://mirrormarkets.vercel.app";
const SB_URL = "https://vbujjdfmpxicmspgwjgt.supabase.co";
const SB_ANON = "sb_publishable_1hgT1z4vFtHMaOvEycuzkQ_LyKcqEJg"; // public-safe anon key

const A_ADDR = "2TLJmckmT2m47mZXVSMMkGpEy1fxFrKCYuGPkNzF4C1E";
const B_ADDR = "77ePZVv9oK3qwbBpzjRZPVCNXnbVRmhuEVjHZ8D2Wj6U";

type Result = { item: string; pass: boolean; evidence: string[] };
const results: Result[] = [];
function record(item: string, pass: boolean, evidence: string[]) {
  results.push({ item, pass, evidence });
  console.log(`\n### ${item}: ${pass ? "PASS" : "FAIL"}`);
  for (const e of evidence) console.log(`    ${e}`);
}
function log(...a: unknown[]) {
  console.log(" ", ...a);
}

async function api(
  path: string,
  body: unknown,
  token?: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${APP}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(text) as Record<string, unknown>;
  } catch {
    parsed = { _raw: text.slice(0, 500) };
  }
  return { status: res.status, body: parsed };
}

/** GET JSON from the app. Copy reads are private to the session wallet,
 * so callers pass the follower's SIWS JWT. */
async function apiGet(
  path: string,
  token?: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${APP}${path}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

async function supa(table: string, query: string): Promise<Record<string, unknown>[]> {
  const res = await fetch(`${SB_URL}/rest/v1/${table}?${query}`, {
    headers: {
      apikey: SB_ANON,
      authorization: `Bearer ${SB_ANON}`,
      accept: "application/json",
    },
  });
  if (!res.ok) throw new Error(`Supabase REST ${table} -> ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return (await res.json()) as Record<string, unknown>[];
}

/** Copy events for follower B via the app API (service-role read; bypasses anon RLS).
 * Session required — the follower is the session wallet, so B's JWT is passed. */
async function opportunities(
  status: string,
  token: string,
): Promise<Record<string, unknown>[]> {
  const res = await apiGet(`/api/copy/opportunities?follower=${B_ADDR}&status=${status}`, token);
  if (res.status !== 200) throw new Error(`opportunities ${status} -> ${res.status}: ${JSON.stringify(res.body)}`);
  return (res.body.opportunities as Record<string, unknown>[]) ?? [];
}

async function getJwt(kp: { publicKey: PublicKey; secretKey: Uint8Array }): Promise<string> {
  const addr = kp.publicKey.toBase58();
  const nonceRes = await api("/api/auth/nonce", { walletAddress: addr });
  if (nonceRes.status !== 200) throw new Error(`nonce failed ${nonceRes.status}: ${JSON.stringify(nonceRes.body)}`);
  const nonce = nonceRes.body.nonce as string;
  const msg = new TextEncoder().encode(siwsMessage(addr, nonce));
  const sig = Buffer.from(nacl.sign.detached(msg, kp.secretKey)).toString("base64");
  const verifyRes = await api("/api/auth/verify", { walletAddress: addr, nonce, signature: sig });
  if (verifyRes.status !== 200) throw new Error(`verify failed ${verifyRes.status}: ${JSON.stringify(verifyRes.body)}`);
  return verifyRes.body.token as string;
}

async function freshMarket(conn: ReturnType<typeof connection>, pda: PublicKey): Promise<MarketView> {
  const readOnly = getReadOnlyClient(conn);
  const markets = await listMarkets(readOnly);
  const m = markets.find((x) => x.pda.equals(pda));
  if (!m) throw new Error(`Market ${pda.toBase58()} not found on-chain.`);
  return m;
}

async function buyYes(
  conn: ReturnType<typeof connection>,
  kp: { publicKey: PublicKey },
  pda: PublicKey,
  amountMicro: number,
): Promise<{ sig: string; outMicro: number; feeMicro: number }> {
  const m = await freshMarket(conn, pda);
  const quote = getTradeQuote(m.account, "usdcToYes", micro(amountMicro));
  const client = createBurnerClient(conn, kp as never);
  const sig = await client.send.swap(pda, "usdcToYes", amountMicro, quote.minOutMicro);
  await withTimeout(conn.confirmTransaction(sig, "confirmed"), 60_000, "swap confirmation");
  const v = await verifyTransaction(conn, sig, { expectedSigner: kp.publicKey.toBase58() });
  if (!v.ok) throw new Error(`swap verification failed: ${v.error}`);
  return { sig, outMicro: quote.outMicro, feeMicro: quote.feeMicro };
}

async function main() {
  guardDevnet();
  const conn = connection();
  const builder = loadOrCreateKeypair("BUILDER_WALLET_SECRET");
  const traderA = loadOrCreateKeypair("DEMO_A_SECRET");
  const traderB = loadOrCreateKeypair("DEMO_B_SECRET");
  if (builder.publicKey.toBase58() !== "FqbhAP1wSPRRtCpwrHYqcfGTkYdwUTt7kb2xytTNeGcZ") throw new Error("Builder key mismatch.");
  if (traderA.publicKey.toBase58() !== A_ADDR) throw new Error("Trader A key mismatch.");
  if (traderB.publicKey.toBase58() !== B_ADDR) throw new Error("Trader B key mismatch.");

  const b0 = await getBalances(conn, builder.publicKey);
  const a0 = await getBalances(conn, traderA.publicKey);
  const bb0 = await getBalances(conn, traderB.publicKey);
  log(`balances before — builder SOL ${b0.sol} mUSDC ${b0.usdc}; A SOL ${a0.sol} mUSDC ${a0.usdc}; B SOL ${bb0.sol} mUSDC ${bb0.usdc}`);

  const jwtA = await getJwt(traderA);
  const jwtB = await getJwt(traderB);
  log("SIWS sessions minted for A, B.");

  const builderClient = createBurnerClient(conn, builder);

  // ================= ITEM 4 (redo) — full copy flow on a fresh 360s market =================
  let m4Id = 0;
  let m4Pda = "";
  let event4Id = "";
  let leaderTrade4Id = "";
  let sigB4 = "";
  let buyBOut = 0;
  try {
    const res = await builderClient.send.createMarket({
      name: "Audit verify r2: will BTC close above $100k in 6 minutes?",
      durationSecs: 360,
      initialPriceBps: 5000,
      depositUsdc: 10,
    });
    m4Id = res.marketId;
    m4Pda = res.marketPda;
    log(`item4 market #${m4Id} PDA ${m4Pda} create sig ${res.signature} ${solscanTxUrl(res.signature)}`);

    const buyA = await buyYes(conn, traderA, new PublicKey(m4Pda), 5_000_000);
    log(`A bought YES 5 mUSDC: out ${buyA.outMicro} fee ${buyA.feeMicro} sig ${buyA.sig}`);
    const recA = await api(
      "/api/trades/record",
      {
        walletAddress: A_ADDR,
        signature: buyA.sig,
        marketId: m4Id,
        side: "yes",
        direction: "usdcToYes",
        amountMicro: 5_000_000,
        expectedOutMicro: buyA.outMicro,
        feeMicro: buyA.feeMicro,
        priceBps: 5000,
      },
      jwtA,
    );
    log(`A trades/record: HTTP ${recA.status} created=${recA.body.created} copyEventIds=${JSON.stringify(recA.body.copyEventIds)}`);
    const tradeA = recA.body.trade as Record<string, unknown>;
    leaderTrade4Id = tradeA.id as string;
    const eventIds = (recA.body.copyEventIds as string[]) ?? [];
    if (eventIds.length !== 1) throw new Error(`expected exactly 1 copy event, got ${eventIds.length}`);
    event4Id = eventIds[0];

    // Verify the event via the app API (pending list for follower B).
    const pending = await opportunities("pending", jwtB);
    const evPending = pending.find((o) => (o.event as Record<string, unknown>).id === event4Id);
    const evRow = evPending?.event as Record<string, unknown> | undefined;
    log(`opportunities pending: event ${event4Id} found=${!!evPending} proposed=${evRow?.proposed_amount_micro}`);
    if (!evPending || (evRow?.proposed_amount_micro as number) !== 2_500_000) {
      throw new Error(`event not pending with proposed 2500000 (found=${!!evPending}, proposed=${evRow?.proposed_amount_micro})`);
    }

    const buyB = await buyYes(conn, traderB, new PublicKey(m4Pda), 2_500_000);
    sigB4 = buyB.sig;
    buyBOut = buyB.outMicro;
    log(`B copied YES 2.5 mUSDC: out ${buyB.outMicro} fee ${buyB.feeMicro} sig ${sigB4}`);
    const recB = await api(
      "/api/trades/record",
      {
        walletAddress: B_ADDR,
        signature: sigB4,
        marketId: m4Id,
        side: "yes",
        direction: "usdcToYes",
        amountMicro: 2_500_000,
        expectedOutMicro: buyB.outMicro,
        feeMicro: buyB.feeMicro,
        priceBps: 5000,
        isCopy: true,
        leaderTradeId: leaderTrade4Id,
      },
      jwtB,
    );
    log(`B trades/record (copy): HTTP ${recB.status} created=${recB.body.created}`);
    const exec = await api(
      "/api/copy/execute",
      { copyEventId: event4Id, followerSignature: sigB4, executedAmountMicro: 2_500_000 },
      jwtB,
    );
    log(`B copy/execute: HTTP ${exec.status} ${JSON.stringify(exec.body).slice(0, 300)}`);

    const bTrades = await supa("trades", `select=id,signature,is_copy,leader_trade_id,amount_micro&signature=eq.${sigB4}`);
    const executed = await opportunities("executed", jwtB);
    const evExec = executed.find((o) => (o.event as Record<string, unknown>).id === event4Id);
    const evExecRow = evExec?.event as Record<string, unknown> | undefined;
    const pendingAfter = await opportunities("pending", jwtB);
    const stillPending = pendingAfter.some((o) => (o.event as Record<string, unknown>).id === event4Id);
    const pass =
      exec.status === 200 &&
      bTrades.length === 1 &&
      !!evExec &&
      (evExecRow?.executed_amount_micro as number) === 2_500_000 &&
      !stillPending;
    record("4 — full copy flow (fresh 360s market) [redo]", pass, [
      `market #${m4Id} PDA ${m4Pda}`,
      `A buy sig ${buyA.sig} (5 mUSDC YES, out ${buyA.outMicro})`,
      `A trades/record HTTP ${recA.status}, created=${recA.body.created}, copyEventIds=${JSON.stringify(eventIds)}`,
      `copy event ${event4Id} pending via /api/copy/opportunities, proposed=${evRow?.proposed_amount_micro}`,
      `B copy sig ${sigB4} (2.5 mUSDC YES, out ${buyB.outMicro})`,
      `B trades/record HTTP ${recB.status}, created=${recB.body.created}`,
      `B copy/execute HTTP ${exec.status}`,
      `REST trades for B sig: ${bTrades.length} row(s), is_copy=${bTrades[0]?.is_copy}, leader_trade_id match=${bTrades[0]?.leader_trade_id === leaderTrade4Id}`,
      `opportunities executed: event found=${!!evExec}, executed_amount=${evExecRow?.executed_amount_micro}, follower_signature match=${evExecRow?.follower_signature === sigB4}`,
      `opportunities pending still lists event: ${stillPending} (must be false)`,
    ]);
  } catch (e) {
    record("4 — full copy flow (fresh 360s market) [redo]", false, [
      `market #${m4Id} PDA ${m4Pda} event ${event4Id} leaderTrade ${leaderTrade4Id} B sig ${sigB4}`,
      `ERROR: ${(e as Error).message}`,
    ]);
  }

  // ================= ITEM 5 (re-check) — round-1 event still pending =================
  try {
    const event5Id = "af3fe3c2-7505-4384-9e26-3f37bec11db5";
    const pending = await opportunities("pending", jwtB);
    const ev = pending.find((o) => (o.event as Record<string, unknown>).id === event5Id);
    const evRow = ev?.event as Record<string, unknown> | undefined;
    const executed = await opportunities("executed", jwtB);
    const evExec = executed.find((o) => (o.event as Record<string, unknown>).id === event5Id);
    const sigB5 = "4rwjo19pRMVRr1zBZw5cWq8c7Ja7MLj8YyGHae2cgAtg5W1PPzgorFanp2wQkrg2yZt7Kmg6tbWJMgjZEp5PQ1L5";
    const bTrades = await supa("trades", `select=id,signature&signature=eq.${sigB5}`);
    const pass = !!ev && (evRow?.status as string) === "pending" && !evExec && bTrades.length === 0;
    record("5 — oversized/tampered copy rejected [event-status recheck]", pass, [
      `round-1 evidence: execute 4,000,000 -> HTTP 400 "Executed amount 4000000 exceeds the proposed copy amount 2500000."`,
      `round-1 evidence: execute 2,500,000 with max_per_trade lowered to 1,000,000 -> HTTP 400 "Executed amount 2500000 exceeds the max per trade 1000000."`,
      `round-1 evidence: settings restored to max_per_trade 5,000,000 (HTTP 200)`,
      `opportunities pending: event ${event5Id} found=${!!ev}, status=${evRow?.status}, proposed=${evRow?.proposed_amount_micro}`,
      `opportunities executed lists event: ${!!evExec} (must be false)`,
      `REST trades for oversized sig ${sigB5}: ${bTrades.length} row(s) (must be 0)`,
    ]);
  } catch (e) {
    record("5 — oversized/tampered copy rejected [event-status recheck]", false, [`ERROR: ${(e as Error).message}`]);
  }

  // ================= ITEM 9 (redo) — idempotent re-runs =================
  try {
    if (!sigB4 || !event4Id) throw new Error("item 4 redo did not produce a B trade/event to re-run");
    const again = await api(
      "/api/trades/record",
      {
        walletAddress: B_ADDR,
        signature: sigB4,
        marketId: m4Id,
        side: "yes",
        direction: "usdcToYes",
        amountMicro: 2_500_000,
        expectedOutMicro: buyBOut,
        feeMicro: null,
        priceBps: 5000,
        isCopy: true,
        leaderTradeId: leaderTrade4Id,
      },
      jwtB,
    );
    const rowsAfter = await supa("trades", `select=id,signature&signature=eq.${sigB4}`);
    const execAgain = await api(
      "/api/copy/execute",
      { copyEventId: event4Id, followerSignature: sigB4, executedAmountMicro: 2_500_000 },
      jwtB,
    );
    const executed = await opportunities("executed", jwtB);
    const evExec = executed.filter((o) => (o.event as Record<string, unknown>).id === event4Id);
    const evRow = evExec[0]?.event as Record<string, unknown> | undefined;
    const pass =
      again.status === 200 &&
      (again.body.created as boolean) === false &&
      rowsAfter.length === 1 &&
      execAgain.status === 409 &&
      evExec.length === 1 &&
      (evRow?.executed_amount_micro as number) === 2_500_000;
    record("9 — idempotent re-runs [redo]", pass, [
      `re-submit B copy trade ${sigB4}: HTTP ${again.status} created=${again.body.created} (must be false)`,
      `REST trades for that sig: ${rowsAfter.length} row(s) (must stay 1)`,
      `re-submit copy/execute for event ${event4Id}: HTTP ${execAgain.status} body=${JSON.stringify(execAgain.body)} (must be 409)`,
      `opportunities executed lists event ${evExec.length} time(s) (must be 1), executed_amount=${evRow?.executed_amount_micro}`,
    ]);
  } catch (e) {
    record("9 — idempotent re-runs [redo]", false, [`ERROR: ${(e as Error).message}`]);
  }

  const b1 = await getBalances(conn, builder.publicKey);
  const a1 = await getBalances(conn, traderA.publicKey);
  const bb1 = await getBalances(conn, traderB.publicKey);
  log(`balances after — builder SOL ${b1.sol} mUSDC ${b1.usdc}; A SOL ${a1.sol} mUSDC ${a1.usdc}; B SOL ${bb1.sol} mUSDC ${bb1.usdc}`);
  log(
    `spend this round — builder SOL ${(b0.sol - b1.sol).toFixed(4)} mUSDC ${(b0.usdc - b1.usdc).toFixed(4)}; ` +
      `A SOL ${(a0.sol - a1.sol).toFixed(4)} mUSDC ${(a0.usdc - a1.usdc).toFixed(4)}; ` +
      `B SOL ${(bb0.sol - bb1.sol).toFixed(4)} mUSDC ${(bb0.usdc - bb1.usdc).toFixed(4)}`,
  );

  console.log("\n================ SUMMARY ================");
  for (const r of results) console.log(`${r.pass ? "PASS" : "FAIL"} — ${r.item}`);
  const failed = results.filter((r) => !r.pass);
  if (failed.length) {
    console.log(`\n${failed.length} item(s) FAILED.`);
    process.exit(1);
  }
  console.log("\nAll items PASSED.");
}

main().catch((e) => {
  console.error("audit-verify-round2 failed:", (e as Error).message);
  process.exit(1);
});
