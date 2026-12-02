import { AnchorProvider, Wallet } from "@anchor-lang/core";
import { SystemProgram } from "@solana/web3.js";
import { connection, guardDevnet, loadKeypair, solscanTxUrl } from "./common";
import { getSettlementProgram, settlementPausePda } from "../src/lib/predict/oracle";

async function main() {
  guardDevnet();
  const conn = connection();
  const builder = loadKeypair("BUILDER_WALLET_SECRET")!;
  const provider = new AnchorProvider(conn, new Wallet(builder), { commitment: "confirmed" });
  const program = getSettlementProgram(provider);
  const [pausePda] = settlementPausePda();
  console.log("pause PDA:", pausePda.toBase58());
  const existing = await conn.getAccountInfo(pausePda);
  console.log("existing pause account:", existing ? `yes (${existing.data.length} bytes)` : "no");
  if (existing) {
    console.log("initialize_pause already done — skipping send.");
  } else {
    const sig = await program.methods
      .initializePause()
      .accounts({ payer: builder.publicKey, pauseConfig: pausePda, systemProgram: SystemProgram.programId })
      .rpc();
    console.log("initialize_pause sig:", sig);
    console.log("Solscan:", solscanTxUrl(sig));
    const tx = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    console.log("tx err:", tx?.meta?.err ?? null, "slot:", tx?.slot);
    if (tx?.meta?.err) throw new Error("initialize_pause tx failed on-chain");
  }
  // Verify: decode SettlementPause via program.account (cast).
  const acct = await (program.account as any).settlementPause.fetch(pausePda);
  console.log("verified: paused =", acct.paused, "pauseAuthority =", acct.pauseAuthority.toBase58());
  if (acct.paused !== false) throw new Error("pause account paused != false");
  if (acct.pauseAuthority.toBase58() !== builder.publicKey.toBase58()) throw new Error("pause authority is not builder");
  console.log("INITIALIZE_PAUSE OK");
}
main().catch((e) => { console.error("init-pause failed:", e.message); process.exit(1); });
