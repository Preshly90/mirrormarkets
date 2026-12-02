import { PublicKey } from "@solana/web3.js";
import { connection } from "./common";
import { getSettlementProgramId, isSettlementProgramDeployed } from "../src/lib/predict/oracle";
async function main() {
  const conn = connection();
  const pid = getSettlementProgramId();
  const info = await conn.getAccountInfo(pid);
  console.log("programId:", pid.toBase58());
  console.log("exists:", !!info, "executable:", info?.executable, "owner:", info?.owner.toBase58(), "lamports:", info?.lamports, "dataLen:", info?.data.length);
  console.log("isSettlementProgramDeployed:", await isSettlementProgramDeployed(conn));
  const tx = await conn.getTransaction("3VUihApVGBegGHb1mBg21JTKskeTNzfe1RbHRQEYHphMa1FNewrW54QR3Wae6F6uFkyJ5LM6bq4x2ChwEbdkgQsh", { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
  console.log("deploy tx err:", tx?.meta?.err ?? null, "slot:", tx?.slot);
}
main().catch(e => { console.error(e); process.exit(1); });
