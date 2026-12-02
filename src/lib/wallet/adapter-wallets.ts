import { BackpackWalletAdapter } from "@solana/wallet-adapter-backpack";
import type { Adapter } from "@solana/wallet-adapter-base";
import { PhantomWalletAdapter } from "@solana/wallet-adapter-phantom";
import { SolflareWalletAdapter } from "@solana/wallet-adapter-solflare";

/**
 * The explicit wallet adapters behind the Connect modal.
 *
 * Each adapter is imported from its own package — NOT from the
 * @solana/wallet-adapter-wallets barrel, whose ESM build pulls in the
 * Ledger transport (extensionless imports Node's ESM loader cannot
 * resolve in the vitest environment) and ships every adapter in the
 * bundle. Backpack is not in that barrel at all
 * (@solana/wallet-adapter-wallets@0.19.40 exports no Backpack adapter),
 * so it comes from the standalone @solana/wallet-adapter-backpack
 * package. Every adapter here reports NotDetected when its extension
 * is absent, so each lists in the modal exactly the same way — never
 * as a fake "installed" wallet. When Backpack IS installed it also
 * registers itself via Wallet Standard; the explicit adapter is what
 * makes it appear when it isn't.
 */
export function createAdapterWallets(): Adapter[] {
  return [new PhantomWalletAdapter(), new SolflareWalletAdapter(), new BackpackWalletAdapter()];
}
