/** Solscan Devnet links — every trade shows its independently verifiable link. */
import { SOLSCAN_CLUSTER } from "@/lib/predict/constants";

export function solscanTxUrl(signature: string): string {
  return `https://solscan.io/tx/${signature}?cluster=${SOLSCAN_CLUSTER}`;
}

export function solscanAccountUrl(address: string): string {
  return `https://solscan.io/account/${address}?cluster=${SOLSCAN_CLUSTER}`;
}
