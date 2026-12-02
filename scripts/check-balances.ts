import { Keypair } from "@solana/web3.js";
import bs58 from "bs58";
import { getBalances } from "../src/lib/predict/burner";
import { connection } from "./common";

async function main() {
  const conn = connection();
  for (const n of ["DEMO_A_SECRET", "DEMO_B_SECRET", "DEMO_C_SECRET", "BUILDER_WALLET_SECRET"]) {
    const s = process.env[n];
    if (!s) {
      console.log(n, "not set");
      continue;
    }
    const kp = Keypair.fromSecretKey(bs58.decode(s.trim()));
    const b = await getBalances(conn, kp.publicKey);
    console.log(n, kp.publicKey.toBase58(), "SOL", b.sol.toFixed(4), "mUSDC", b.usdc);
  }
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
