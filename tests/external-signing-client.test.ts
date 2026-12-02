import { describe, expect, it } from "vitest";
import { AnchorProvider } from "@anchor-lang/core";
import { Connection, Keypair } from "@solana/web3.js";
import { getSigningClient } from "@/lib/predict/client";
import { MUSDC_MINT, PROGRAM_ID, RPC_URL } from "@/lib/predict/constants";
import { adapterWalletToAnchorWallet } from "@/lib/wallet/resolve-active-wallet";

// A signing client built from a mock adapter wallet — the exact path the
// WalletProvider takes when Phantom / Solflare / Backpack is connected.
// No real wallet extension and no network: constructing the client is pure
// (only send/flows calls hit the RPC).

function mockAdapterWallet() {
  const kp = Keypair.generate();
  return {
    keypair: kp,
    publicKey: kp.publicKey,
    signTransaction: async <T>(tx: T): Promise<T> => tx,
    signAllTransactions: async <T>(txs: T[]): Promise<T[]> => txs,
  };
}

describe("signing client from a mock adapter wallet", () => {
  it("creates a client bound to the adapter wallet, program and mint", () => {
    const mock = mockAdapterWallet();
    const anchorWallet = adapterWalletToAnchorWallet(mock);
    expect(anchorWallet).not.toBeNull();

    const connection = new Connection(RPC_URL, "confirmed");
    const provider = new AnchorProvider(connection, anchorWallet!, {
      commitment: "confirmed",
    });
    const client = getSigningClient(provider);

    expect(client.walletPubkey().toBase58()).toBe(mock.publicKey.toBase58());
    expect(client.programId.toBase58()).toBe(PROGRAM_ID.toBase58());
    expect(client.collateralMint.toBase58()).toBe(MUSDC_MINT.toBase58());
    expect(client.connection).toBe(connection);
    expect(client.program.programId.toBase58()).toBe(PROGRAM_ID.toBase58());
  });

  it("refuses a mock adapter wallet that cannot sign", () => {
    const mock = mockAdapterWallet();
    expect(
      adapterWalletToAnchorWallet({
        publicKey: mock.publicKey,
        signTransaction: undefined,
        signAllTransactions: mock.signAllTransactions,
      }),
    ).toBeNull();
  });
});
