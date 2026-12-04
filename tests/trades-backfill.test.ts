/**
 * Tests for POST /api/trades/backfill (recovery for trades whose
 * client-side recording was lost):
 * - 401 without a SIWS session; 403 when the wallet is not the session wallet.
 * - A verified swap that is not yet recorded is recorded through the
 *   atomic record_trade RPC with VERIFIED on-chain amounts (never client
 *   claims — the request body carries no amounts at all).
 * - An already-recorded signature is reported, not re-recorded.
 * - A candidate that fails verification is reported as failed, never recorded.
 * - Non-swap signatures (faucet/claim) and swaps on markets missing
 *   on-chain are skipped with a reason, not recorded.
 * - A cross-side swap records with a null price (no mUSDC leg).
 *
 * The scan + decode path is REAL (lib/predict/backfill over a fake
 * connection serving IDL-encoded swap transactions); only the RPC
 * connection, the verifier, the market client and Supabase are faked.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { Keypair } from "@solana/web3.js";
import { mintSessionJwt } from "@/lib/supabase/server";

process.env.SUPABASE_JWT_SECRET = "test-jwt-secret-for-backfill-tests";

const WALLET = Keypair.generate().publicKey.toBase58();
const OTHER_WALLET = Keypair.generate().publicKey.toBase58();
const MARKET_PDA = Keypair.generate().publicKey.toBase58();
const SWAP_SIG = "swap-signature-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const FAUCET_SIG = "faucet-signature-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

const fakeDb = vi.hoisted(() => ({
  signatures: [] as { signature: string; slot: number; blockTime: number | null; err: unknown }[],
  txBySig: {} as Record<string, unknown>,
  marketAccount: null as Record<string, unknown> | null,
  existingTrade: null as Record<string, unknown> | null,
  rpcCalls: [] as { name: string; params: Record<string, unknown> }[],
  rpcError: null as { message: string } | null,
  verifyOk: true,
  verifyOutputMicro: 7_347_884,
}));

vi.mock("@/lib/supabase/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/supabase/server")>();

  class FakeQuery {
    constructor(private readonly table: string) {}
    select() {
      return this;
    }
    eq() {
      return this;
    }
    in() {
      return this;
    }
    upsert() {
      return this;
    }
    async maybeSingle() {
      if (this.table === "trades") return { data: fakeDb.existingTrade, error: null };
      return { data: null, error: null };
    }
    then(resolve: (v: unknown) => void) {
      resolve({ data: null, error: null });
    }
  }

  async function fakeRpc(name: string, params: Record<string, unknown>) {
    fakeDb.rpcCalls.push({ name, params });
    if (name !== "record_trade") {
      return { data: null, error: { message: `unknown function ${name}` } };
    }
    if (fakeDb.rpcError) return { data: null, error: fakeDb.rpcError };
    return {
      data: {
        created: true,
        trade: { id: "trade-1", signature: params.p_signature },
        copy_event_ids: [],
      },
      error: null,
    };
  }

  const fakeClient = { from: (table: string) => new FakeQuery(table), rpc: fakeRpc };
  return { ...actual, getServiceClient: () => fakeClient };
});

vi.mock("@/lib/predict/verify", () => ({
  verifyTransaction: vi.fn(
    async (
      _connection: unknown,
      _signature: string,
      opts?: { expected?: { amountMicro?: number; direction?: string } },
    ) => {
      if (!fakeDb.verifyOk) return { ok: false, error: "Transaction not found on devnet" };
      const amountMicro = opts?.expected?.amountMicro ?? 5_000_000;
      return {
        ok: true,
        slot: 999,
        swap: {
          inputMicro: amountMicro,
          outputMicro: fakeDb.verifyOutputMicro,
          inputMint: "in-mint",
          outputMint: "out-mint",
          minOutputMicro: 1,
          txFeeLamports: 5000,
        },
      };
    },
  ),
}));

vi.mock("@/lib/solana/connection", () => ({
  getConnection: () => ({
    getSignaturesForAddress: async () => fakeDb.signatures,
    getParsedTransaction: async (signature: string) => fakeDb.txBySig[signature] ?? null,
  }),
}));

vi.mock("@/lib/predict/client", () => ({
  getReadOnlyClient: () => ({
    fetchMarket: async () => fakeDb.marketAccount,
  }),
}));

import { POST } from "@/app/api/trades/backfill/route";
import { fakeMarketAccount, fakeParsedTx, swapInstruction } from "./backfill-helpers";

function postBackfill(walletAddress: string, token: string | null) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  const req = new NextRequest("http://localhost/api/trades/backfill", {
    method: "POST",
    headers,
    body: JSON.stringify({ walletAddress }),
  });
  return POST(req);
}

function swapSignatureSet() {
  fakeDb.signatures = [{ signature: SWAP_SIG, slot: 528872583, blockTime: 1_796_264_513, err: null }];
  fakeDb.txBySig = {
    [SWAP_SIG]: fakeParsedTx({
      slot: 528872583,
      instructions: [swapInstruction(MARKET_PDA, WALLET, "UsdcToYes", 5_000_000, 4_500_000)],
    }),
  };
}

beforeEach(() => {
  fakeDb.signatures = [];
  fakeDb.txBySig = {};
  fakeDb.marketAccount = fakeMarketAccount({ marketId: 69793227030882 });
  fakeDb.existingTrade = null;
  fakeDb.rpcCalls = [];
  fakeDb.rpcError = null;
  fakeDb.verifyOk = true;
  fakeDb.verifyOutputMicro = 7_347_884;
});

describe("POST /api/trades/backfill", () => {
  it("requires a SIWS session", async () => {
    const res = await postBackfill(WALLET, null);
    expect(res.status).toBe(401);
  });

  it("rejects a wallet that is not the session wallet", async () => {
    const res = await postBackfill(OTHER_WALLET, mintSessionJwt(WALLET));
    expect(res.status).toBe(403);
  });

  it("records a verified missing swap through record_trade with verified amounts", async () => {
    swapSignatureSet();
    const res = await postBackfill(WALLET, mintSessionJwt(WALLET));
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      recorded: { signature: string; marketId: number; side: string; direction: string; amountMicro: number; outputMicro: number }[];
      alreadyRecorded: unknown[];
      failed: unknown[];
    };
    expect(body.recorded).toHaveLength(1);
    expect(body.recorded[0]).toMatchObject({
      signature: SWAP_SIG,
      marketId: 69793227030882,
      side: "yes",
      direction: "usdcToYes",
      amountMicro: 5_000_000,
      outputMicro: 7_347_884,
    });
    expect(body.alreadyRecorded).toHaveLength(0);
    expect(body.failed).toHaveLength(0);
    expect(fakeDb.rpcCalls).toHaveLength(1);
    expect(fakeDb.rpcCalls[0]).toMatchObject({
      name: "record_trade",
      params: {
        p_signature: SWAP_SIG,
        p_wallet_address: WALLET,
        p_market_id: 69793227030882,
        p_side: "yes",
        p_direction: "usdcToYes",
        p_amount_micro: 5_000_000,
        p_expected_out_micro: 7_347_884,
        p_fee_micro: null,
        p_price_bps: 6805,
        p_is_copy: false,
        p_leader_trade_id: null,
        p_copy_events: null,
      },
    });
  });

  it("reports an already-recorded signature instead of re-recording it", async () => {
    swapSignatureSet();
    fakeDb.existingTrade = { id: "existing-trade", signature: SWAP_SIG };
    const res = await postBackfill(WALLET, mintSessionJwt(WALLET));
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      recorded: unknown[];
      alreadyRecorded: { signature: string }[];
    };
    expect(body.recorded).toHaveLength(0);
    expect(body.alreadyRecorded).toHaveLength(1);
    expect(body.alreadyRecorded[0].signature).toBe(SWAP_SIG);
    expect(fakeDb.rpcCalls).toHaveLength(0);
  });

  it("reports a failed verification and records nothing", async () => {
    swapSignatureSet();
    fakeDb.verifyOk = false;
    const res = await postBackfill(WALLET, mintSessionJwt(WALLET));
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      recorded: unknown[];
      failed: { signature: string; reason: string }[];
    };
    expect(body.recorded).toHaveLength(0);
    expect(body.failed).toHaveLength(1);
    expect(body.failed[0].signature).toBe(SWAP_SIG);
    expect(body.failed[0].reason).toMatch(/verification failed/i);
    expect(fakeDb.rpcCalls).toHaveLength(0);
  });

  it("skips non-swap signatures with a reason", async () => {
    fakeDb.signatures = [
      { signature: FAUCET_SIG, slot: 1, blockTime: 1_796_264_500, err: null },
    ];
    fakeDb.txBySig = { [FAUCET_SIG]: fakeParsedTx({ instructions: [] }) };
    const res = await postBackfill(WALLET, mintSessionJwt(WALLET));
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      recorded: unknown[];
      skipped: { signature: string; reason: string }[];
    };
    expect(body.recorded).toHaveLength(0);
    expect(body.skipped).toHaveLength(1);
    expect(body.skipped[0].signature).toBe(FAUCET_SIG);
    expect(fakeDb.rpcCalls).toHaveLength(0);
  });

  it("skips a swap whose market account is missing on-chain", async () => {
    swapSignatureSet();
    fakeDb.marketAccount = null;
    const res = await postBackfill(WALLET, mintSessionJwt(WALLET));
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      recorded: unknown[];
      skipped: { signature: string; reason: string }[];
    };
    expect(body.recorded).toHaveLength(0);
    expect(body.skipped).toHaveLength(1);
    expect(body.skipped[0].reason).toMatch(/not found on-chain/);
    expect(fakeDb.rpcCalls).toHaveLength(0);
  });

  it("records a cross-side swap with a null price", async () => {
    fakeDb.signatures = [{ signature: SWAP_SIG, slot: 2, blockTime: 1_796_264_513, err: null }];
    fakeDb.txBySig = {
      [SWAP_SIG]: fakeParsedTx({
        slot: 2,
        instructions: [swapInstruction(MARKET_PDA, WALLET, "YesToNo", 4_000_000, 3_900_000)],
      }),
    };
    fakeDb.verifyOutputMicro = 4_000_000;
    const res = await postBackfill(WALLET, mintSessionJwt(WALLET));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { recorded: { direction: string }[] };
    expect(body.recorded).toHaveLength(1);
    expect(body.recorded[0].direction).toBe("yesToNo");
    expect(fakeDb.rpcCalls).toHaveLength(1);
    expect(fakeDb.rpcCalls[0].params.p_price_bps).toBeNull();
    expect(fakeDb.rpcCalls[0].params.p_direction).toBe("yesToNo");
  });
});
