/**
 * Single shared Solana Connection (devnet). One connection app-wide keeps
 * RPC usage low — the public devnet endpoint rate-limits hard (429).
 */
import { Connection } from "@solana/web3.js";
import { RPC_URL } from "@/lib/predict/constants";

let connection: Connection | null = null;

/** The shared devnet connection (commitment: confirmed). */
export function getConnection(): Connection {
  if (!connection) {
    connection = new Connection(RPC_URL, "confirmed");
  }
  return connection;
}
