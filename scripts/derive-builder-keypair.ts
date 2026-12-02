import dotenv from "dotenv";
import { writeFileSync, chmodSync } from "node:fs";
import bs58 from "bs58";
dotenv.config({ path: ".env.local" });
const secret = bs58.decode(process.env.BUILDER_WALLET_SECRET!.trim());
writeFileSync("/tmp/builder-keypair.json", JSON.stringify(Array.from(secret)));
chmodSync("/tmp/builder-keypair.json", 0o600);
console.log("wrote /tmp/builder-keypair.json");
