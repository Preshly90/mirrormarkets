/**
 * Shared helpers for the devnet rehearsal scripts (scripts/*.ts).
 * - Loads .env.local (never prints secrets — only public addresses).
 * - Loads/saves base58 keypairs in .env.local (gitignored).
 * - Devnet guard: refuses to run against anything but devnet.
 */
import dotenv from "dotenv";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";

// dotenv's default only reads `.env`; our secrets live in `.env.local`.
dotenv.config({ path: join(process.cwd(), ".env.local") });
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
import bs58 from "bs58";
import { getConnection } from "../src/lib/solana/connection";
import { getBalances } from "../src/lib/predict/burner";
import { solscanTxUrl } from "../src/lib/solana/explorer";
import { assertDevnetConfig } from "../src/lib/config";

export { solscanTxUrl };

const ENV_PATH = join(process.cwd(), ".env.local");

export function guardDevnet(): void {
  assertDevnetConfig();
  const mint = process.env.NEXT_PUBLIC_MUSDC_MINT;
  if (mint && mint === "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v") {
    throw new Error("Refusing to run: mainnet USDC mint is blocklisted.");
  }
}

export function connection(): Connection {
  return getConnection();
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Race a promise against a timeout (devnet calls can hang indefinitely). */
export async function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Load a keypair from a base58 env var, or null when absent/invalid. */
export function loadKeypair(envName: string): Keypair | null {
  const secret = process.env[envName];
  if (!secret) return null;
  try {
    return Keypair.fromSecretKey(bs58.decode(secret.trim()));
  } catch {
    return null;
  }
}

/** Persist a keypair's base58 secret into .env.local (upsert by name). */
export function saveKeypair(envName: string, kp: Keypair): void {
  const line = `${envName}=${bs58.encode(kp.secretKey)}`;
  let content = existsSync(ENV_PATH) ? readFileSync(ENV_PATH, "utf8") : "";
  const re = new RegExp(`^${envName}=.*$`, "m");
  if (re.test(content)) content = content.replace(re, line);
  else content += (content.endsWith("\n") || content === "" ? "" : "\n") + line + "\n";
  writeFileSync(ENV_PATH, content, { mode: 0o600 });
  console.log(`  saved ${envName} to .env.local (secret not printed)`);
}

/** Load an existing keypair or generate + save a fresh one. */
export function loadOrCreateKeypair(envName: string): Keypair {
  const existing = loadKeypair(envName);
  if (existing) {
    console.log(`  loaded ${envName} -> ${existing.publicKey.toBase58()}`);
    return existing;
  }
  const kp = Keypair.generate();
  console.log(`  generated fresh keypair -> ${kp.publicKey.toBase58()}`);
  saveKeypair(envName, kp);
  return kp;
}

/** Try a devnet SOL airdrop (best effort — the public faucet rate-limits). */
export async function airdropSol(
  conn: Connection,
  owner: PublicKey,
  sol = 0.1,
): Promise<boolean> {
  try {
    const sig = await conn.requestAirdrop(owner, Math.round(sol * LAMPORTS_PER_SOL));
    await conn.confirmTransaction(sig, "confirmed");
    return true;
  } catch (e) {
    console.log(`  airdrop failed (rate-limited?): ${(e as Error).message}`);
    return false;
  }
}

export async function printBalances(conn: Connection, owner: PublicKey, label: string) {
  const b = await getBalances(conn, owner);
  console.log(`  ${label}: ${owner.toBase58()} — SOL ${b.sol.toFixed(4)}, mUSDC ${b.usdc}`);
  return b;
}
