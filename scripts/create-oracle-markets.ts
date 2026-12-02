import { AnchorProvider, Wallet } from "@anchor-lang/core";
import { writeFileSync } from "node:fs";
import { connection, guardDevnet, loadKeypair, solscanTxUrl } from "./common";
import { createOracleMarket, fetchOracleConfig, fetchPushFeedPrice, PYTH_FEEDS } from "../src/lib/predict/oracle";

async function main() {
  guardDevnet();
  const conn = connection();
  const builder = loadKeypair("BUILDER_WALLET_SECRET")!;
  const provider = new AnchorProvider(conn, new Wallet(builder), { commitment: "confirmed" });

  const price = await fetchPushFeedPrice(conn, "SOL");
  if (!price) throw new Error("Could not read SOL push price");
  const solUsd = Number(price.priceRaw) * 10 ** price.expo;
  console.log(`SOL/USD push price: $${solUsd.toFixed(4)} (raw ${price.priceRaw}, expo ${price.expo}, conf ${price.confRaw}, publishTime ${price.publishTime}, now ${Math.floor(Date.now()/1000)})`);
  const targetYes = Math.round(solUsd * 0.95 * 100) / 100; // 5% below -> expect YES
  const targetNo = Math.round(solUsd * 1.05 * 100) / 100;  // 5% above -> expect NO
  console.log(`targets: YES-market $${targetYes} | NO-market $${targetNo}`);

  const feed = PYTH_FEEDS.SOL.feedId;
  const yes = await createOracleMarket(provider, {
    asset: "SOL", operator: "above", targetPriceUsd: targetYes,
    name: `Will SOL/USD trade above $${targetYes} at expiry?`,
    durationSecs: 360, initialPriceBps: 0,
    observationPolicy: "at_expiry", observationWindowSecs: 3600,
    maxStalenessSecs: 300, maxConfBps: 200, settleTimeoutSecs: 604800,
  });
  console.log("YES market:", JSON.stringify(yes, null, 2), "Solscan:", solscanTxUrl(yes.signature));
  const yesCfg = await fetchOracleConfig(provider, new (await import("@solana/web3.js")).PublicKey(yes.marketPda));
  console.log("YES config on-chain:", JSON.stringify({ ...yesCfg, targetPrice6dp: yesCfg.targetPrice6dp.toString() }));

  const no = await createOracleMarket(provider, {
    asset: "SOL", operator: "above", targetPriceUsd: targetNo,
    name: `Will SOL/USD trade above $${targetNo} at expiry?`,
    durationSecs: 360, initialPriceBps: 0,
    observationPolicy: "at_expiry", observationWindowSecs: 3600,
    maxStalenessSecs: 300, maxConfBps: 200, settleTimeoutSecs: 604800,
  });
  console.log("NO market:", JSON.stringify(no, null, 2), "Solscan:", solscanTxUrl(no.signature));
  const noCfg = await fetchOracleConfig(provider, new (await import("@solana/web3.js")).PublicKey(no.marketPda));
  console.log("NO config on-chain:", JSON.stringify({ ...noCfg, targetPrice6dp: noCfg.targetPrice6dp.toString() }));

  const state = {
    feedId: feed, solPriceAtCreation: solUsd, pushPublishTime: price.publishTime,
    createdAt: new Date().toISOString(),
    yesMarket: { ...yes, targetUsd: targetYes, expectedOutcome: "yes" },
    noMarket: { ...no, targetUsd: targetNo, expectedOutcome: "no" },
  };
  writeFileSync("scripts/oracle-demo-state.json", JSON.stringify(state, null, 2));
  console.log("saved scripts/oracle-demo-state.json");
}
main().catch((e) => { console.error("create-oracle-markets failed:", e.message); process.exit(1); });
