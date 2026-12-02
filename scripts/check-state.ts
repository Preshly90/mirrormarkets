import { Connection, PublicKey } from "@solana/web3.js";
import { connection, loadKeypair } from "./common";
import { fetchPushFeedPrice, PYTH_FEEDS } from "../src/lib/predict/oracle";
import { getBalances } from "../src/lib/predict/burner";
import { getSettlementProgramId, isSettlementProgramDeployed } from "../src/lib/predict/oracle";

async function main() {
  const conn = connection();
  const builder = loadKeypair("BUILDER_WALLET_SECRET")!;
  const a = loadKeypair("DEMO_A_SECRET")!;
  const b = loadKeypair("DEMO_B_SECRET")!;
  console.log("builder", builder.publicKey.toBase58());
  console.log("A", a.publicKey.toBase58());
  console.log("B", b.publicKey.toBase58());
  for (const [kp, label] of [[builder,"builder"],[a,"A"],[b,"B"]] as const) {
    const bal = await getBalances(conn, kp.publicKey);
    console.log(`${label}: SOL ${bal.sol} mUSDC ${bal.usdc}`);
  }
  const push = new PublicKey(PYTH_FEEDS.SOL.feedAccount);
  const info = await conn.getAccountInfo(push);
  console.log("push account owner:", info?.owner.toBase58(), "len:", info?.data.length);
  const price = await fetchPushFeedPrice(conn, "SOL");
  console.log("push price:", price ? { priceRaw: price.priceRaw.toString(), confRaw: price.confRaw.toString(), expo: price.expo, publishTime: price.publishTime, usd: Number(price.priceRaw) * 10 ** price.expo } : null);
  console.log("now unix:", Math.floor(Date.now()/1000));
  console.log("settlement program deployed?", await isSettlementProgramDeployed(conn), getSettlementProgramId().toBase58());
  const recv = await conn.getAccountInfo(new PublicKey("rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ"));
  console.log("receiver program exists:", !!recv, "executable:", recv?.executable);
}
main().catch(e => { console.error(e); process.exit(1); });
