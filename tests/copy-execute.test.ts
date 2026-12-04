import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { Keypair } from "@solana/web3.js";
import { mintSessionJwt, walletUuid } from "@/lib/supabase/server";

// Regression (audit Findings 1, 3, 5):
// - Finding 1: /api/copy/execute must ACCEPT a trade the browser already
//   recorded via /api/trades/record (same signature) when every field
//   matches the copy event, and 409 when any field differs. It must also
//   report a conflict when the conditional event update matches no row.
// - Finding 5: the executed amount must be capped server-side (proposed
//   amount, current copy settings, exposure) — the browser check is not a
//   security boundary — and the transaction must verify as the claimed swap.
// - Finding 3: a SIWS session for the follower wallet is required.

process.env.SUPABASE_JWT_SECRET = "test-jwt-secret-for-copy-execute-tests";

const FOLLOWER = Keypair.generate().publicKey.toBase58();
const LEADER = Keypair.generate().publicKey.toBase58();
const MARKET_ID = 267361431037972;

const fakeDb = vi.hoisted(() => ({
  event: null as Record<string, unknown> | null,
  followerWallet: "",
  leaderTrade: null as Record<string, unknown> | null,
  existingTrade: null as Record<string, unknown> | null,
  settings: null as Record<string, unknown> | null,
  marketCategory: null as string | null,
  exposureEvents: [] as Record<string, unknown>[],
  // The conditional event update returns a row when true, null when false
  // (another request already consumed the event).
  updateReturnsRow: true,
  insertTradeError: null as { code: string; message: string } | null,
  insertedTrades: [] as Record<string, unknown>[],
  insertedEvents: [] as Record<string, unknown>[],
  updatedEvents: [] as Record<string, unknown>[],
  verifyCalls: [] as unknown[][],
}));

vi.mock("@/lib/supabase/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/supabase/server")>();

  class FakeQuery {
    calls: string[] = [];
    private insertValues: Record<string, unknown> | null = null;
    private updateValues: Record<string, unknown> | null = null;
    constructor(private readonly table: string) {}
    select(cols: string) {
      this.calls.push(`select:${cols}`);
      return this;
    }
    eq(col: string, value: unknown) {
      this.calls.push(`eq:${col}:${JSON.stringify(value)}`);
      return this;
    }
    in(col: string, values: unknown[]) {
      this.calls.push(`in:${col}:${JSON.stringify(values)}`);
      return this;
    }
    insert(values: Record<string, unknown>) {
      this.calls.push("insert");
      this.insertValues = values;
      return this;
    }
    update(values: Record<string, unknown>) {
      this.calls.push(`update:${JSON.stringify(values)}`);
      this.updateValues = values;
      return this;
    }
    // Thenable: queries awaited directly (exposure list, bare updates).
    then(resolve: (v: unknown) => void) {
      if (this.table === "copy_events" && this.calls.some((c) => c.startsWith("in:"))) {
        resolve({ data: fakeDb.exposureEvents, error: null });
        return;
      }
      resolve({ data: null, error: null });
    }
    async single() {
      if (this.table === "trades" && this.insertValues) {
        if (fakeDb.insertTradeError) {
          return { data: null, error: fakeDb.insertTradeError };
        }
        const row = { id: "trade-new", ...this.insertValues };
        fakeDb.insertedTrades.push(row);
        return { data: row, error: null };
      }
      if (this.table === "copy_events" && this.insertValues) {
        const row = { id: "event-new", ...this.insertValues };
        fakeDb.insertedEvents.push(row);
        return { data: row, error: null };
      }
      return { data: null, error: null };
    }
    async maybeSingle() {
      if (this.calls.some((c) => c.startsWith("update:"))) {
        if (this.updateValues) fakeDb.updatedEvents.push(this.updateValues);
        return {
          data: fakeDb.updateReturnsRow ? { id: fakeDb.event?.id ?? "event-1" } : null,
          error: null,
        };
      }
      switch (this.table) {
        case "copy_events":
          return { data: fakeDb.event, error: null };
        case "profiles":
          return {
            data: fakeDb.followerWallet ? { wallet_address: fakeDb.followerWallet } : null,
            error: null,
          };
        case "trades": {
          // Two different lookups hit this table: the leader trade by id
          // and the follower trade by signature. Dispatch on the eq column.
          if (this.calls.some((c) => c.startsWith("eq:id:"))) {
            return { data: fakeDb.leaderTrade, error: null };
          }
          return { data: fakeDb.existingTrade, error: null };
        }
        case "copy_settings":
          return { data: fakeDb.settings, error: null };
        case "markets":
          return {
            data: fakeDb.marketCategory ? { category: fakeDb.marketCategory } : null,
            error: null,
          };
        default:
          return { data: null, error: null };
      }
    }
  }

  const fakeClient = { from: (table: string) => new FakeQuery(table) };
  return { ...actual, getServiceClient: () => fakeClient };
});

vi.mock("@/lib/predict/verify", () => ({
  verifyTransaction: vi.fn(async (...args: unknown[]) => {
    fakeDb.verifyCalls.push(args);
    // Verified on-chain deltas for the 2.5 mUSDC follower buy: 4m YES
    // tokens out (the mock's fixed executed amount in BODY below).
    return {
      ok: true,
      slot: 999,
      swap: {
        inputMicro: 2_500_000,
        outputMicro: 4_000_000,
        inputMint: "musdc",
        outputMint: "yes",
        minOutputMicro: 3_900_000,
        txFeeLamports: 5000,
      },
    };
  }),
}));

vi.mock("@/lib/solana/connection", () => ({
  getConnection: () => ({}),
}));

vi.mock("@/lib/predict/client", () => ({
  getReadOnlyClient: () => ({
    marketPda: (id: number) => `pda-${id}`,
    fetchMarket: async () => ({}),
  }),
}));

vi.mock("@/lib/predict/pm-amm-helpers", () => ({
  marketState: () => ({ resolved: false, expired: false }),
}));

vi.mock("@/lib/api/profiles", () => ({
  ensureProfile: vi.fn(async () => undefined),
}));

// Imported AFTER the mocks so the route picks them up.
import { POST } from "@/app/api/copy/execute/route";
import { verifyTransaction } from "@/lib/predict/verify";

function freshEvent(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "event-1",
    leader_trade_id: "trade-leader",
    follower_id: walletUuid(FOLLOWER),
    leader_id: walletUuid(LEADER),
    market_id: MARKET_ID,
    proposed_amount_micro: 2_500_000,
    executed_amount_micro: null,
    follower_signature: null,
    status: "pending",
    ...over,
  };
}

function freshSettings(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    follower_id: walletUuid(FOLLOWER),
    leader_id: walletUuid(LEADER),
    enabled: true,
    max_per_trade_micro: 5_000_000,
    min_trade_micro: 100_000,
    max_exposure_micro: 25_000_000,
    categories: ["Crypto"],
    ...over,
  };
}

function matchingTrade(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "trade-follower",
    signature: "sig-follower",
    wallet_id: walletUuid(FOLLOWER),
    wallet_address: FOLLOWER,
    market_id: MARKET_ID,
    side: "yes",
    direction: "usdcToYes",
    amount_micro: 2_500_000,
    is_copy: true,
    leader_trade_id: "trade-leader",
    ...over,
  };
}

function postExecute(
  body: Record<string, unknown>,
  token: string | null = mintSessionJwt(FOLLOWER),
): Promise<Response> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  const req = new NextRequest("http://localhost/api/copy/execute", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  return POST(req);
}

const BODY = {
  copyEventId: "event-1",
  followerSignature: "sig-follower",
  executedAmountMicro: 2_500_000,
};

describe("POST /api/copy/execute — Finding 1 idempotency", () => {
  beforeEach(() => {
    fakeDb.event = freshEvent();
    fakeDb.followerWallet = FOLLOWER;
    fakeDb.leaderTrade = {
      id: "trade-leader",
      side: "yes",
      direction: "usdcToYes",
      price_bps: 5000,
    };
    fakeDb.existingTrade = null;
    fakeDb.settings = freshSettings();
    fakeDb.marketCategory = "Crypto";
    // The pending event itself counts at its proposed amount.
    fakeDb.exposureEvents = [
      { proposed_amount_micro: 2_500_000, executed_amount_micro: null, status: "pending" },
    ];
    fakeDb.updateReturnsRow = true;
    fakeDb.insertTradeError = null;
    fakeDb.insertedTrades = [];
    fakeDb.insertedEvents = [];
    fakeDb.updatedEvents = [];
    fakeDb.verifyCalls = [];
  });

  it("reuses the trade /api/trades/record already recorded and marks the event executed", async () => {
    fakeDb.existingTrade = matchingTrade();

    const res = await postExecute(BODY);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { event?: { status?: string }; trade?: { id?: string } };
    expect(body.event?.status).toBe("executed");
    expect(body.trade?.id).toBe("trade-follower");
    // No second trade row was inserted for the same signature.
    expect(fakeDb.insertedTrades).toHaveLength(0);
    expect(fakeDb.updatedEvents).toHaveLength(1);
    // The transaction was verified as the claimed swap, exact amount.
    expect(fakeDb.verifyCalls).toHaveLength(1);
    const opts = fakeDb.verifyCalls[0][2] as {
      expectedSigner?: string;
      expected?: Record<string, unknown>;
    };
    expect(opts.expectedSigner).toBe(FOLLOWER);
    expect(opts.expected).toEqual({
      operation: "swap",
      marketId: MARKET_ID,
      side: "yes",
      direction: "usdcToYes",
      amountMicro: 2_500_000,
    });
  });

  it("inserts the follower trade when no row exists yet", async () => {
    const res = await postExecute(BODY);
    expect(res.status).toBe(200);
    expect(fakeDb.insertedTrades).toHaveLength(1);
    const row = fakeDb.insertedTrades[0];
    expect(row.signature).toBe("sig-follower");
    expect(row.wallet_id).toBe(walletUuid(FOLLOWER));
    expect(row.market_id).toBe(MARKET_ID);
    expect(row.side).toBe("yes");
    expect(row.is_copy).toBe(true);
    expect(row.leader_trade_id).toBe("trade-leader");
    expect(row.amount_micro).toBe(2_500_000);
  });

  it("stores the VERIFIED on-chain output, not null and not the leader's price", async () => {
    // Phase 2: copy/execute used to insert expected_out_micro: null and
    // the leader's price_bps — the only null-output rows in the ledger.
    // The verifier's actual deltas (2.5m mUSDC in -> 4m tokens out) are
    // now stored, with the price derived from them (2.5/4 = 6250 bps),
    // not the leader's 5000 bps.
    const res = await postExecute(BODY);
    expect(res.status).toBe(200);
    expect(fakeDb.insertedTrades).toHaveLength(1);
    const row = fakeDb.insertedTrades[0];
    expect(row.expected_out_micro).toBe(4_000_000);
    expect(row.price_bps).toBe(6250);
    expect(row.fee_micro).toBeNull();
  });

  it("fails closed when verification returns no swap deltas (no null-output row)", async () => {
    vi.mocked(verifyTransaction).mockResolvedValueOnce({ ok: true, slot: 999 });

    const res = await postExecute(BODY);
    expect(res.status).toBe(500);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toMatch(/did not return verified on-chain swap amounts/);
    expect(fakeDb.insertedTrades).toHaveLength(0);
    expect(fakeDb.updatedEvents).toHaveLength(0);
  });

  it("rejects 409 when the existing trade does not match the copy event", async () => {
    // Same signature, but recorded for a different amount.
    fakeDb.existingTrade = matchingTrade({ amount_micro: 1_000_000 });

    const res = await postExecute(BODY);
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toMatch(/different trade/);
    // The event was NOT consumed.
    expect(fakeDb.updatedEvents).toHaveLength(0);
  });

  it("rejects 409 when the existing trade is not a copy of this leader trade", async () => {
    fakeDb.existingTrade = matchingTrade({ is_copy: false, leader_trade_id: null });

    const res = await postExecute(BODY);
    expect(res.status).toBe(409);
  });

  it("reports a conflict when the event update matches no row (already consumed)", async () => {
    fakeDb.updateReturnsRow = false;

    const res = await postExecute(BODY);
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toMatch(/already consumed/);
    // The trade WAS recorded — but the response must not claim success.
    expect(fakeDb.insertedTrades).toHaveLength(1);
  });

  it("rejects a non-integer executed amount", async () => {
    const res = await postExecute({ ...BODY, executedAmountMicro: 2_500_000.5 });
    expect(res.status).toBe(400);
  });
});

describe("POST /api/copy/execute — Finding 5 server-side caps", () => {
  beforeEach(() => {
    fakeDb.event = freshEvent();
    fakeDb.followerWallet = FOLLOWER;
    fakeDb.leaderTrade = {
      id: "trade-leader",
      side: "yes",
      direction: "usdcToYes",
      price_bps: 5000,
    };
    fakeDb.existingTrade = null;
    fakeDb.settings = freshSettings();
    fakeDb.marketCategory = "Crypto";
    fakeDb.exposureEvents = [
      { proposed_amount_micro: 2_500_000, executed_amount_micro: null, status: "pending" },
    ];
    fakeDb.updateReturnsRow = true;
    fakeDb.insertTradeError = null;
    fakeDb.insertedTrades = [];
    fakeDb.updatedEvents = [];
    fakeDb.verifyCalls = [];
  });

  it("rejects an executed amount above the proposed amount", async () => {
    const res = await postExecute({ ...BODY, executedAmountMicro: 2_500_001 });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toMatch(/exceeds the proposed copy amount/);
    expect(fakeDb.verifyCalls).toHaveLength(0);
  });

  it("rejects an amount above the current max per trade", async () => {
    fakeDb.event = freshEvent({ proposed_amount_micro: 5_000_000 });
    fakeDb.exposureEvents = [
      { proposed_amount_micro: 5_000_000, executed_amount_micro: null, status: "pending" },
    ];
    fakeDb.settings = freshSettings({ max_per_trade_micro: 1_000_000 });

    const res = await postExecute({ ...BODY, executedAmountMicro: 2_500_000 });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toMatch(/max per trade/);
  });

  it("rejects an amount below the current minimum trade", async () => {
    fakeDb.settings = freshSettings({ min_trade_micro: 3_000_000 });

    const res = await postExecute(BODY);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toMatch(/below the minimum trade/);
  });

  it("rejects when copy settings are disabled", async () => {
    fakeDb.settings = freshSettings({ enabled: false });

    const res = await postExecute(BODY);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toMatch(/disabled/);
  });

  it("rejects a market outside the category allow-list", async () => {
    fakeDb.settings = freshSettings({ categories: ["Sports"] });

    const res = await postExecute(BODY);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toMatch(/allow-list/);
  });

  it("rejects when exposure after execution exceeds the max exposure", async () => {
    // Another open copy (24 mUSDC proposed) + this event (2.5 mUSDC).
    fakeDb.exposureEvents = [
      { proposed_amount_micro: 24_000_000, executed_amount_micro: null, status: "pending" },
      { proposed_amount_micro: 2_500_000, executed_amount_micro: null, status: "pending" },
    ];

    const res = await postExecute(BODY);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toMatch(/max exposure/);
  });

  it("rejects a copy event for a leader sell", async () => {
    fakeDb.leaderTrade = {
      id: "trade-leader",
      side: "yes",
      direction: "yesToUsdc",
      price_bps: 5000,
    };

    const res = await postExecute(BODY);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toMatch(/sells cannot be copied/);
  });
});

describe("POST /api/copy/execute — Finding 3 auth", () => {
  beforeEach(() => {
    fakeDb.event = freshEvent();
    fakeDb.followerWallet = FOLLOWER;
    fakeDb.leaderTrade = {
      id: "trade-leader",
      side: "yes",
      direction: "usdcToYes",
      price_bps: 5000,
    };
    fakeDb.existingTrade = null;
    fakeDb.settings = freshSettings();
    fakeDb.marketCategory = "Crypto";
    fakeDb.exposureEvents = [
      { proposed_amount_micro: 2_500_000, executed_amount_micro: null, status: "pending" },
    ];
    fakeDb.updateReturnsRow = true;
    fakeDb.insertTradeError = null;
    fakeDb.insertedTrades = [];
    fakeDb.updatedEvents = [];
    fakeDb.verifyCalls = [];
  });

  it("requires a SIWS session (401 without a token)", async () => {
    const res = await postExecute(BODY, null);
    expect(res.status).toBe(401);
  });

  it("rejects a session for a different wallet (403)", async () => {
    const res = await postExecute(BODY, mintSessionJwt(LEADER));
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toMatch(/follower wallet/);
  });
});
