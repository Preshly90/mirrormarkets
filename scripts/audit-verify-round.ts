/**
 * scripts/audit-verify-round.ts — Devnet verification round for the
 * MirrorMarkets QA audit ("Verification still required on Devnet", items 4–9).
 *
 * Runs live against Solana devnet (mock USDC only) and the deployed Vercel
 * app (https://mirrormarkets.vercel.app). Every write endpoint is called
 * with a real SIWS session for the acting wallet. Results are printed as
 * they happen and summarised at the end; nothing is written to
 * docs/TRACTION.md and no app source is touched.
 *
 * Usage: npx tsx scripts/audit-verify-round.ts
 */
import { PublicKey } from "@solana/web3.js";
import { createBurnerClient, getBalances } from "../src/lib/predict/burner";
import { getReadOnlyClient } from "../src/lib/predict/client";
import { listMarkets, type MarketView } from "../src/lib/predict/markets";
import { getTradeQuote } from "../src/lib/predict/quotes";
import { verifyTransaction } from "../src/lib/predict/verify";
import { micro, toMicro, human } from "../src/lib/predict/units";
import { siwsMessage } from "../src/lib/auth/siws";
import { walletUuid } from "../src/lib/supabase/server";
import nacl from "tweetnacl";
import {
  connection,
  guardDevnet,
  loadOrCreateKeypair,
  sleep,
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

/** POST JSON to the app, returning status + parsed body. */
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

/** Read-only Supabase REST query (anon key). */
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

/** Mint a SIWS JWT for a demo wallet keypair. */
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

async function waitForExpiry(conn: ReturnType<typeof connection>, pda: PublicKey, timeoutMs = 9 * 60_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const m = await freshMarket(conn, pda);
    if (m.status !== "active") {
      log(`market #${m.marketId} is ${m.status} — proceeding.`);
      return m;
    }
    if (Date.now() > deadline) throw new Error(`Timed out waiting for market #${m.marketId} to expire.`);
    log(`market #${m.marketId} expires in ${m.state.secondsLeft}s — waiting…`);
    await sleep(15000);
  }
}

/** Buy YES with `amountMicro` mUSDC-micro on a market; returns { sig, quote }. */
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
  if (builder.publicKey.toBase58() !== "FqbhAP1wSPRRtCpwrHYqcfGTkYdwUTt7kb2xytTNeGcZ") throw new Error("Builder key mismatch — refusing to run.");
  if (traderA.publicKey.toBase58() !== A_ADDR) throw new Error("Trader A key mismatch — refusing to run.");
  if (traderB.publicKey.toBase58() !== B_ADDR) throw new Error("Trader B key mismatch — refusing to run.");

  const b0 = await getBalances(conn, builder.publicKey);
  const a0 = await getBalances(conn, traderA.publicKey);
  const bb0 = await getBalances(conn, traderB.publicKey);
  log(`balances before — builder SOL ${b0.sol} mUSDC ${b0.usdc}; A SOL ${a0.sol} mUSDC ${a0.usdc}; B SOL ${bb0.sol} mUSDC ${bb0.usdc}`);

  const jwtA = await getJwt(traderA);
  const jwtB = await getJwt(traderB);
  const jwtBuilder = await getJwt(builder);
  log("SIWS sessions minted for A, B, builder.");

  // --- Copy settings B -> A (needed for item 4 events) ---
  const settingsRes = await apiGet(
    `/api/copy/settings?follower=${B_ADDR}&leader=${A_ADDR}`,
    jwtB,
  );
  const existingSettings = (settingsRes.body.settings as Record<string, unknown>[]) ?? [];
  if (existingSettings.length === 0) {
    const up = await api("/api/copy/settings", { followerWallet: B_ADDR, leaderWallet: A_ADDR }, jwtB);
    log(`copy settings B->A created: HTTP ${up.status} ${JSON.stringify(up.body).slice(0, 200)}`);
  } else {
    const s = existingSettings[0];
    log(`copy settings B->A exist: enabled=${s.enabled} ratio=${s.copy_ratio_bps} max/trade=${s.max_per_trade_micro} maxExp=${s.max_exposure_micro} min=${s.min_trade_micro} cats=${JSON.stringify(s.categories)}`);
  }

  const builderClient = createBurnerClient(conn, builder);

  // ================= ITEM 4 — full copy flow on a fresh 360s market =================
  let m4Id = 0;
  let m4Pda = "";
  let event4Id = "";
  let leaderTrade4Id = "";
  let sigB4 = "";
  try {
    const res = await builderClient.send.createMarket({
      name: "Audit verify: will BTC close above $100k in 6 minutes?",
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
    const evRows = await supa("copy_events", `select=id,status,proposed_amount_micro,executed_amount_micro,follower_signature&id=eq.${event4Id}`);
    log(`copy event ${event4Id}: ${JSON.stringify(evRows)}`);
    const proposed = evRows[0]?.proposed_amount_micro as number;
    if (proposed !== 2_500_000) throw new Error(`expected proposed 2500000, got ${proposed}`);

    const buyB = await buyYes(conn, traderB, new PublicKey(m4Pda), 2_500_000);
    sigB4 = buyB.sig;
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
    const evAfter = await supa("copy_events", `select=id,status,executed_amount_micro,follower_signature&id=eq.${event4Id}`);
    const pass =
      exec.status === 200 &&
      bTrades.length === 1 &&
      (evAfter[0]?.status as string) === "executed" &&
      (evAfter[0]?.executed_amount_micro as number) === 2_500_000;
    record("4 — full copy flow (fresh 360s market)", pass, [
      `market #${m4Id} PDA ${m4Pda}`,
      `A buy sig ${buyA.sig} (5 mUSDC YES, out ${buyA.outMicro})`,
      `A trades/record HTTP ${recA.status}, created=${recA.body.created}, copyEventIds=${JSON.stringify(eventIds)}`,
      `copy event ${event4Id} proposed=${proposed}`,
      `B copy sig ${sigB4} (2.5 mUSDC YES, out ${buyB.outMicro})`,
      `B trades/record HTTP ${recB.status}, created=${recB.body.created}`,
      `B copy/execute HTTP ${exec.status}`,
      `REST trades for B sig: ${bTrades.length} row(s)`,
      `REST copy event status=${evAfter[0]?.status} executed_amount=${evAfter[0]?.executed_amount_micro}`,
    ]);
  } catch (e) {
    record("4 — full copy flow (fresh 360s market)", false, [
      `market #${m4Id} PDA ${m4Pda} event ${event4Id} leaderTrade ${leaderTrade4Id} B sig ${sigB4}`,
      `ERROR: ${(e as Error).message}`,
    ]);
  }

  // ================= ITEM 5 — oversized / tampered copy =================
  let m5Id = 0;
  let m5Pda = "";
  let event5Id = "";
  let sigB5 = "";
  try {
    const res = await builderClient.send.createMarket({
      name: "Audit verify: will BTC volatility spike in 6 minutes?",
      durationSecs: 360,
      initialPriceBps: 5000,
      depositUsdc: 10,
    });
    m5Id = res.marketId;
    m5Pda = res.marketPda;
    log(`item5 market #${m5Id} PDA ${m5Pda} create sig ${res.signature}`);

    const buyA = await buyYes(conn, traderA, new PublicKey(m5Pda), 5_000_000);
    const recA = await api(
      "/api/trades/record",
      {
        walletAddress: A_ADDR,
        signature: buyA.sig,
        marketId: m5Id,
        side: "yes",
        direction: "usdcToYes",
        amountMicro: 5_000_000,
        expectedOutMicro: buyA.outMicro,
        feeMicro: buyA.feeMicro,
        priceBps: 5000,
      },
      jwtA,
    );
    const eventIds = (recA.body.copyEventIds as string[]) ?? [];
    if (eventIds.length !== 1) throw new Error(`expected exactly 1 copy event, got ${eventIds.length}`);
    event5Id = eventIds[0];
    log(`item5 event ${event5Id} created (proposed 2500000 expected)`);

    // B swaps 4 mUSDC — LARGER than the 2.5 mUSDC proposal. Deliberately NOT recorded via trades/record.
    const buyB = await buyYes(conn, traderB, new PublicKey(m5Pda), 4_000_000);
    sigB5 = buyB.sig;
    log(`B oversized swap 4 mUSDC sig ${sigB5} (NOT recorded via trades/record)`);

    // Attempt 1: executedAmountMicro 4,000,000 > proposed 2,500,000.
    const execOver = await api(
      "/api/copy/execute",
      { copyEventId: event5Id, followerSignature: sigB5, executedAmountMicro: 4_000_000 },
      jwtB,
    );
    log(`oversized execute (4m > proposed 2.5m): HTTP ${execOver.status} ${JSON.stringify(execOver.body)}`);

    // Attempt 2: lower max_per_trade to 1,000,000, then execute at 2,500,000
    // (== proposed, so the proposed check passes and the max_per_trade check must fire).
    const lower = await api(
      "/api/copy/settings",
      { followerWallet: B_ADDR, leaderWallet: A_ADDR, maxPerTradeMicro: 1_000_000 },
      jwtB,
    );
    log(`settings lowered max_per_trade->1m: HTTP ${lower.status}`);
    const execMax = await api(
      "/api/copy/execute",
      { copyEventId: event5Id, followerSignature: sigB5, executedAmountMicro: 2_500_000 },
      jwtB,
    );
    log(`over-max execute (2.5m > max 1m): HTTP ${execMax.status} ${JSON.stringify(execMax.body)}`);
    const restore = await api(
      "/api/copy/settings",
      { followerWallet: B_ADDR, leaderWallet: A_ADDR, maxPerTradeMicro: 5_000_000 },
      jwtB,
    );
    log(`settings restored max_per_trade->5m: HTTP ${restore.status}`);

    const evAfter = await supa("copy_events", `select=id,status,executed_amount_micro&id=eq.${event5Id}`);
    const bTrades = await supa("trades", `select=id,signature&signature=eq.${sigB5}`);
    const pass =
      execOver.status === 400 &&
      execMax.status === 400 &&
      (evAfter[0]?.status as string) === "pending" &&
      bTrades.length === 0;
    record("5 — oversized/tampered copy rejected", pass, [
      `market #${m5Id} PDA ${m5Pda}, event ${event5Id} (proposed 2500000)`,
      `B oversized swap sig ${sigB5} (4 mUSDC, never recorded)`,
      `execute 4,000,000: HTTP ${execOver.status} body=${JSON.stringify(execOver.body)}`,
      `execute 2,500,000 with max_per_trade lowered to 1,000,000: HTTP ${execMax.status} body=${JSON.stringify(execMax.body)}`,
      `settings restore HTTP ${restore.status}`,
      `REST copy event status=${evAfter[0]?.status} (must stay pending)`,
      `REST trades for oversized sig: ${bTrades.length} row(s) (must be 0)`,
    ]);
  } catch (e) {
    record("5 — oversized/tampered copy rejected", false, [
      `market #${m5Id} PDA ${m5Pda} event ${event5Id} B sig ${sigB5}`,
      `ERROR: ${(e as Error).message}`,
    ]);
  }

  // ================= ITEM 6 — non-swap tx to trades/record =================
  try {
    const createSig = "48tTTMuLKTPVtHJ72Zpx1oNaLv2k74JZn8ZGccBBmwRm9R87kXc85rjt1dx3LLvStByhYycSGQCKADo9aoSD2Ahj";
    const res6 = await api(
      "/api/trades/record",
      {
        walletAddress: "FqbhAP1wSPRRtCpwrHYqcfGTkYdwUTt7kb2xytTNeGcZ",
        signature: createSig,
        marketId: 267361431037972,
        side: "yes",
        direction: "usdcToYes",
        amountMicro: 5_000_000,
        expectedOutMicro: 8_000_000,
        feeMicro: 100_000,
        priceBps: 5000,
      },
      jwtBuilder,
    );
    const rows = await supa("trades", `select=id,signature&signature=eq.${createSig}`);
    const pass = res6.status === 400 && rows.length === 0;
    record("6 — non-swap tx (createMarket) to trades/record", pass, [
      `submitted createMarket sig ${createSig} as a 5 mUSDC YES swap`,
      `HTTP ${res6.status} body=${JSON.stringify(res6.body)}`,
      `REST trades for that signature: ${rows.length} row(s) (must be 0)`,
    ]);
  } catch (e) {
    record("6 — non-swap tx (createMarket) to trades/record", false, [`ERROR: ${(e as Error).message}`]);
  }

  // ================= ITEM 7 — non-claim tx to claims/record =================
  try {
    const buySig = "3UmM9VuieRAxX2CDnFCv32XvWq2bycFTWzWVbh5r9RN6jKDj4uFBzzWyz2sejKfxcdHxYk8g5eqpwaAcZSkLdqBD";
    const res7 = await api(
      "/api/claims/record",
      { walletAddress: A_ADDR, signature: buySig, marketId: 267361431037972, side: "yes" },
      jwtA,
    );
    const rows = await supa("claims", `select=id,signature&signature=eq.${buySig}`);
    const pass = res7.status === 400 && rows.length === 0;
    record("7 — non-claim tx (swap) to claims/record", pass, [
      `submitted A buy sig ${buySig} as a claim`,
      `HTTP ${res7.status} body=${JSON.stringify(res7.body)}`,
      `REST claims for that signature: ${rows.length} row(s) (must be 0)`,
    ]);
  } catch (e) {
    record("7 — non-claim tx (swap) to claims/record", false, [`ERROR: ${(e as Error).message}`]);
  }

  // ================= ITEM 8 — losing-only claim + recompute =================
  let m8Id = 0;
  let m8Pda = "";
  let claimSig8 = "";
  try {
    const res = await builderClient.send.createMarket({
      name: "Audit verify: will BTC close above $100k in 6 minutes?",
      durationSecs: 360,
      initialPriceBps: 5000,
      depositUsdc: 10,
    });
    m8Id = res.marketId;
    m8Pda = res.marketPda;
    log(`item8 market #${m8Id} PDA ${m8Pda} create sig ${res.signature}`);

    const buyA = await buyYes(conn, traderA, new PublicKey(m8Pda), 5_000_000);
    const recA = await api(
      "/api/trades/record",
      {
        walletAddress: A_ADDR,
        signature: buyA.sig,
        marketId: m8Id,
        side: "yes",
        direction: "usdcToYes",
        amountMicro: 5_000_000,
        expectedOutMicro: buyA.outMicro,
        feeMicro: buyA.feeMicro,
        priceBps: 5000,
      },
      jwtA,
    );
    log(`A bought YES 5 mUSDC on #${m8Id}: sig ${buyA.sig} record HTTP ${recA.status} created=${recA.body.created}`);

    await waitForExpiry(conn, new PublicKey(m8Pda));
    let resolveSig: string;
    try {
      resolveSig = await builderClient.send.resolveMarket(new PublicKey(m8Pda), "no");
    } catch {
      await builderClient.send.accrue(new PublicKey(m8Pda));
      resolveSig = await builderClient.send.resolveMarket(new PublicKey(m8Pda), "no");
    }
    await withTimeout(conn.confirmTransaction(resolveSig, "confirmed"), 60_000, "resolve confirmation");
    log(`market #${m8Id} resolved NO: sig ${resolveSig}`);

    const clientA = createBurnerClient(conn, traderA);
    claimSig8 = await clientA.send.claimWinnings(new PublicKey(m8Pda));
    await withTimeout(conn.confirmTransaction(claimSig8, "confirmed"), 60_000, "claim confirmation");
    const vClaim = await verifyTransaction(conn, claimSig8, { expectedSigner: A_ADDR });
    if (!vClaim.ok) throw new Error(`claim verification failed: ${vClaim.error}`);
    log(`A claim on-chain: sig ${claimSig8} slot ${vClaim.slot}`);

    const claimRes = await api(
      "/api/claims/record",
      { walletAddress: A_ADDR, signature: claimSig8, marketId: m8Id, side: "yes" },
      jwtA,
    );
    log(`claims/record: HTTP ${claimRes.status} ${JSON.stringify(claimRes.body)}`);

    const posBefore = await supa(
      "positions",
      `select=wallet_address,market_id,side,yes_balance_micro,no_balance_micro,cost_basis_micro,realized_pnl_micro,claimed&wallet_id=eq.${walletUuid(A_ADDR)}&market_id=eq.${m8Id}`,
    );
    log(`positions after claim: ${JSON.stringify(posBefore)}`);
    const claimRows = await supa("claims", `select=id,signature,payout_micro&signature=eq.${claimSig8}`);

    const recomp = await api("/api/stats/recompute", {}, jwtA);
    log(`stats/recompute: HTTP ${recomp.status} ${JSON.stringify(recomp.body).slice(0, 300)}`);
    const posAfter = await supa(
      "positions",
      `select=wallet_address,market_id,side,yes_balance_micro,no_balance_micro,cost_basis_micro,realized_pnl_micro,claimed&wallet_id=eq.${walletUuid(A_ADDR)}&market_id=eq.${m8Id}`,
    );
    log(`positions after recompute: ${JSON.stringify(posAfter)}`);

    const p0 = posBefore[0];
    const p1 = posAfter[0];
    const pass =
      claimRes.status === 201 &&
      (claimRes.body.claimedMicro as number) === 0 &&
      (claimRes.body.created as boolean) === true &&
      claimRows.length === 1 &&
      (claimRows[0]?.payout_micro as number) === 0 &&
      p0 &&
      (p0.yes_balance_micro as number) === 0 &&
      (p0.claimed as boolean) === true &&
      p1 &&
      (p1.yes_balance_micro as number) === 0 &&
      (p1.claimed as boolean) === true;
    record("8 — losing-only claim + recompute preserves settlement", pass, [
      `market #${m8Id} PDA ${m8Pda}, A YES 5 mUSDC buy sig ${buyA.sig}`,
      `resolved NO sig ${resolveSig}`,
      `A claim sig ${claimSig8}`,
      `claims/record HTTP ${claimRes.status} body=${JSON.stringify(claimRes.body)}`,
      `REST claims rows for sig: ${claimRows.length}, payout=${claimRows[0]?.payout_micro}`,
      `positions after claim: ${JSON.stringify(posBefore)}`,
      `stats/recompute HTTP ${recomp.status}`,
      `positions after recompute: ${JSON.stringify(posAfter)}`,
    ]);
  } catch (e) {
    record("8 — losing-only claim + recompute preserves settlement", false, [
      `market #${m8Id} PDA ${m8Pda} claim sig ${claimSig8}`,
      `ERROR: ${(e as Error).message}`,
    ]);
  }

  // ================= ITEM 9 — idempotent re-runs =================
  try {
    if (!sigB4 || !event4Id) throw new Error("item 4 did not produce a B trade/event to re-run");
    const again = await api(
      "/api/trades/record",
      {
        walletAddress: B_ADDR,
        signature: sigB4,
        marketId: m4Id,
        side: "yes",
        direction: "usdcToYes",
        amountMicro: 2_500_000,
        expectedOutMicro: null,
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
    const evAfter = await supa("copy_events", `select=id,status,executed_amount_micro&id=eq.${event4Id}`);
    const pass =
      again.status === 200 &&
      (again.body.created as boolean) === false &&
      rowsAfter.length === 1 &&
      execAgain.status === 409 &&
      (evAfter[0]?.status as string) === "executed" &&
      (evAfter[0]?.executed_amount_micro as number) === 2_500_000;
    record("9 — idempotent re-runs", pass, [
      `re-submit B copy trade ${sigB4}: HTTP ${again.status} created=${again.body.created} (must be false)`,
      `REST trades for that sig: ${rowsAfter.length} row(s) (must stay 1)`,
      `re-submit copy/execute for event ${event4Id}: HTTP ${execAgain.status} body=${JSON.stringify(execAgain.body)} (must be 409)`,
      `REST copy event status=${evAfter[0]?.status} executed_amount=${evAfter[0]?.executed_amount_micro} (must stay executed/2500000)`,
    ]);
  } catch (e) {
    record("9 — idempotent re-runs", false, [`ERROR: ${(e as Error).message}`]);
  }

  // --- Final balances / spend ---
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
  console.error("audit-verify-round failed:", (e as Error).message);
  process.exit(1);
});
