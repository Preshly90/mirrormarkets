/**
 * Unit tests for the sent-trade recovery helper
 * (src/lib/predict/recover-sent-trade.ts).
 *
 * The helper exists because Anchor's sendAndConfirm throws and loses the
 * signature when confirmation times out on a slow connection — the
 * transaction may still have landed. The helper re-checks the wallet's
 * recent signatures against the attempted operation instead of trusting
 * the send error.
 *
 * The operation-specific verifier is mocked here: these tests cover the
 * helper's own selection/filtering logic, never the verifier (which has
 * its own suite in tests/verify.test.ts).
 */
import { describe, expect, it, vi, beforeEach } from "vitest";
import { Keypair, type Connection } from "@solana/web3.js";
import { recoverSentTrade } from "@/lib/predict/recover-sent-trade";

vi.mock("@/lib/predict/verify", () => ({
  verifyTransactionWithRetry: vi.fn(),
}));

import { verifyTransactionWithRetry } from "@/lib/predict/verify";

const mockedVerify = vi.mocked(verifyTransactionWithRetry);
const WALLET = Keypair.generate().publicKey.toBase58();
const NOW = Math.floor(Date.now() / 1000);

interface SigEntry {
  signature: string;
  err: unknown;
  blockTime: number | null;
}

function mockConnection(sigs: SigEntry[] | Error): Connection {
  const getSignaturesForAddress = vi.fn();
  if (sigs instanceof Error) {
    getSignaturesForAddress.mockRejectedValue(sigs);
  } else {
    getSignaturesForAddress.mockResolvedValue(sigs);
  }
  return { getSignaturesForAddress } as unknown as Connection;
}

function baseParams(overrides: Record<string, unknown> = {}) {
  return {
    walletAddress: WALLET,
    marketId: 123,
    direction: "usdcToNo",
    amountMicro: 5_000_000,
    side: "no" as const,
    notBeforeSecs: NOW - 60,
    ...overrides,
  };
}

describe("recoverSentTrade", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedVerify.mockResolvedValue({ ok: false, error: "nope" });
  });

  it("returns the signature of a recent swap that verifies", async () => {
    mockedVerify.mockResolvedValue({ ok: true, slot: 1 });
    const conn = mockConnection([{ signature: "good-sig", err: null, blockTime: NOW }]);
    const found = await recoverSentTrade(conn, baseParams());
    expect(found).toBe("good-sig");
    expect(mockedVerify).toHaveBeenCalledWith(
      conn,
      "good-sig",
      {
        expectedSigner: WALLET,
        expected: {
          operation: "swap",
          marketId: 123,
          direction: "usdcToNo",
          amountMicro: 5_000_000,
          side: "no",
        },
      },
      { attempts: 3, delayMs: 4000 },
    );
  });

  it("skips failed and too-old signatures and finds the later good one", async () => {
    mockedVerify.mockImplementation(async (_c, sig) =>
      sig === "good-sig" ? { ok: true, slot: 1 } : { ok: false, error: "nope" },
    );
    const conn = mockConnection([
      { signature: "failed-sig", err: { InstructionError: [0, "Custom"] }, blockTime: NOW },
      { signature: "old-sig", err: null, blockTime: NOW - 1000 },
      { signature: "good-sig", err: null, blockTime: NOW },
    ]);
    const found = await recoverSentTrade(conn, baseParams());
    expect(found).toBe("good-sig");
    // Only the good signature reaches the verifier: the failed one is
    // skipped on err, the old one on blockTime.
    expect(mockedVerify).toHaveBeenCalledTimes(1);
    expect(mockedVerify).toHaveBeenCalledWith(
      expect.anything(),
      "good-sig",
      expect.anything(),
      expect.anything(),
    );
  });

  it("returns null when no recent signature verifies", async () => {
    const conn = mockConnection([
      { signature: "sig-a", err: null, blockTime: NOW },
      { signature: "sig-b", err: null, blockTime: NOW },
    ]);
    const found = await recoverSentTrade(conn, baseParams());
    expect(found).toBeNull();
    expect(mockedVerify).toHaveBeenCalledTimes(2);
  });

  it("returns null and never throws when the signature list RPC fails", async () => {
    const conn = mockConnection(new Error("rpc down"));
    const found = await recoverSentTrade(conn, baseParams());
    expect(found).toBeNull();
    expect(mockedVerify).not.toHaveBeenCalled();
  });

  it("skips signatures without a blockTime (cannot attribute to this attempt)", async () => {
    mockedVerify.mockResolvedValue({ ok: true, slot: 1 });
    const conn = mockConnection([{ signature: "no-time-sig", err: null, blockTime: null }]);
    const found = await recoverSentTrade(conn, baseParams());
    expect(found).toBeNull();
    expect(mockedVerify).not.toHaveBeenCalled();
  });

  it("only inspects the most recent 3 signatures by default", async () => {
    const conn = mockConnection([]);
    await recoverSentTrade(conn, baseParams());
    expect(conn.getSignaturesForAddress).toHaveBeenCalledWith(expect.anything(), { limit: 3 });
  });

  it("treats a signature at exactly notBeforeSecs as in-window", async () => {
    mockedVerify.mockResolvedValue({ ok: true, slot: 1 });
    const conn = mockConnection([{ signature: "edge-sig", err: null, blockTime: NOW - 60 }]);
    const found = await recoverSentTrade(conn, baseParams({ notBeforeSecs: NOW - 60 }));
    expect(found).toBe("edge-sig");
  });
});
