import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { Keypair } from "@solana/web3.js";
import { mintSessionJwt, walletUuid } from "@/lib/supabase/server";

// Regression (audit Findings 3, 4):
// - Finding 4: /api/trades/record must create copy events ONLY for leader
//   BUY directions (usdcToYes/usdcToNo). A leader sell (or cross-side
//   conversion) must create no copy event — the copy UI only buys.
// - Finding 3: a SIWS session for the recorded wallet is required.

process.env.SUPABASE_JWT_SECRET = "test-jwt-secret-for-copy-events-tests";

const LEADER = Keypair.generate().publicKey.toBase58();
const FOLLOWER = Keypair.generate().publicKey.toBase58();
const MARKET_ID = 267361431037972;

const fakeDb = vi.hoisted(() => ({
  marketRow: null as Record<string, unknown> | null,
  existingTrade: null as Record<string, unknown> | null,
  leaderTrade: null as Record<string, unknown> | null,
  settingsLookup: null as Record<string, unknown> | null,
  copyEventLookup: null as Record<string, unknown> | null,
  settingsRows: [] as Record<string, unknown>[],
  exposureEvents: [] as Record<string, unknown>[],
  insertedTrades: [] as Record<string, unknown>[],
  insertedEvents: [] as Record<string, unknown>[],
  upsertedPositions: [] as Record<string, unknown>[],
  rpcCalls: [] as { name: string; params: Record<string, unknown> }[],
}));

vi.mock("@/lib/supabase/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/supabase/server")>();

  class FakeQuery {
    calls: string[] = [];
    private insertValues: Record<string, unknown> | null = null;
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
    upsert(values: Record<string, unknown>) {
      this.calls.push("upsert");
      if (this.table === "positions") fakeDb.upsertedPositions.push(values);
      return this;
    }
    update(values: Record<string, unknown>) {
      this.calls.push(`update:${JSON.stringify(values)}`);
      return this;
    }
    // Thenable: list queries awaited directly (settings, exposure events).
    then(resolve: (v: unknown) => void) {
      switch (this.table) {
        case "copy_settings":
          resolve({ data: fakeDb.settingsRows, error: null });
          return;
        case "copy_events":
          resolve({ data: fakeDb.exposureEvents, error: null });
          return;
        default:
          resolve({ data: null, error: null });
      }
    }
    async single() {
      if (this.table === "trades" && this.insertValues) {
        const row = { id: "trade-1", ...this.insertValues };
        fakeDb.insertedTrades.push(row);
        return { data: row, error: null };
      }
      if (this.table === "copy_events" && this.insertValues) {
        const row = { id: "event-1", ...this.insertValues };
        fakeDb.insertedEvents.push(row);
        return { data: row, error: null };
      }
      return { data: null, error: null };
    }
    async maybeSingle() {
      switch (this.table) {
        case "trades":
          // Two lookups hit this table: the leader trade by id (copy
          // attribution) and the existing trade by signature (idempotency).
          if (this.calls.some((c) => c.startsWith("eq:id:"))) {
            return { data: fakeDb.leaderTrade, error: null };
          }
          return { data: fakeDb.existingTrade, error: null };
        case "markets":
          return { data: fakeDb.marketRow, error: null };
        case "positions":
          return { data: null, error: null };
        case "copy_settings":
          return { data: fakeDb.settingsLookup, error: null };
        case "copy_events":
          return { data: fakeDb.copyEventLookup, error: null };
        default:
          return { data: null, error: null };
      }
    }
  }

  /**
   * Transactional simulation of public.record_trade (migration 0007):
   * trade insert + copy-event inserts happen together or not at all.
   * The route passes VERIFIED on-chain amounts; this fake stores exactly
   * what it is given, so tests can assert the route derived them.
   */
  async function fakeRpc(name: string, params: Record<string, unknown>) {
    fakeDb.rpcCalls.push({ name, params });
    if (name !== "record_trade") {
      return { data: null, error: { message: `unknown function ${name}` } };
    }
    if (fakeDb.existingTrade && fakeDb.existingTrade.signature === params.p_signature) {
      return {
        data: { created: false, trade: fakeDb.existingTrade, copy_event_ids: [] },
        error: null,
      };
    }
    const trade = {
      id: "trade-1",
      signature: params.p_signature,
      wallet_id: params.p_wallet_id,
      wallet_address: params.p_wallet_address,
      market_id: params.p_market_id,
      side: params.p_side,
      direction: params.p_direction,
      amount_micro: params.p_amount_micro,
      expected_out_micro: params.p_expected_out_micro,
      fee_micro: params.p_fee_micro,
      price_bps: params.p_price_bps,
      status: "confirmed",
      slot: params.p_slot,
      is_copy: params.p_is_copy,
      leader_trade_id: params.p_leader_trade_id,
    };
    fakeDb.insertedTrades.push(trade);
    const eventIds: string[] = [];
    const proposals = (params.p_copy_events as { follower_id: string; proposed_amount_micro: number }[] | null) ?? [];
    proposals.forEach((p, i) => {
      const event = {
        id: `event-${i + 1}`,
        leader_trade_id: trade.id,
        follower_id: p.follower_id,
        leader_id: params.p_wallet_id,
        market_id: params.p_market_id,
        proposed_amount_micro: p.proposed_amount_micro,
        status: "pending",
        idempotency_key: `${trade.id}:${p.follower_id}`,
      };
      fakeDb.insertedEvents.push(event);
      eventIds.push(event.id);
    });
    return { data: { created: true, trade, copy_event_ids: eventIds }, error: null };
  }

  const fakeClient = { from: (table: string) => new FakeQuery(table), rpc: fakeRpc };
  return { ...actual, getServiceClient: () => fakeClient };
});

vi.mock("@/lib/predict/verify", () => ({
  // Returns VERIFIED on-chain deltas derived from the expected operation
  // the route passes in — the record route stores these, never the body.
  verifyTransaction: vi.fn(
    async (
      _connection: unknown,
      _signature: string,
      opts?: { expected?: { amountMicro?: number; direction?: string } },
    ) => {
      const amountMicro = opts?.expected?.amountMicro ?? 5_000_000;
      const direction = opts?.expected?.direction ?? "usdcToYes";
      const outputMicro =
        direction === "yesToUsdc" ? 3_000_000 : direction === "yesToNo" ? 4_000_000 : 8_000_000;
      return {
        ok: true,
        slot: 123,
        swap: {
          inputMicro: amountMicro,
          outputMicro,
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
  getConnection: () => ({}),
}));

vi.mock("@/lib/predict/client", () => ({
  getReadOnlyClient: () => ({
    marketPda: (id: number) => `pda-${id}`,
    fetchMarket: async () => null,
  }),
}));

vi.mock("@/lib/api/profiles", () => ({
  ensureProfile: vi.fn(async () => undefined),
}));

// Imported AFTER the mocks so the route picks them up.
import { POST } from "@/app/api/trades/record/route";

function postRecord(
  body: Record<string, unknown>,
  token: string | null = mintSessionJwt(LEADER),
): Promise<Response> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  const req = new NextRequest("http://localhost/api/trades/record", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  return POST(req);
}

function body(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    signature: "sig-trade-1",
    walletAddress: LEADER,
    marketId: MARKET_ID,
    side: "yes",
    direction: "usdcToYes",
    amountMicro: 5_000_000,
    expectedOutMicro: 8_000_000,
    feeMicro: 100_000,
    priceBps: 6250,
    isCopy: false,
    ...over,
  };
}

describe("POST /api/trades/record — Finding 4 copy events only for buys", () => {
  beforeEach(() => {
    fakeDb.marketRow = { market_id: MARKET_ID, category: "Crypto" };
    fakeDb.existingTrade = null;
    fakeDb.leaderTrade = null;
    fakeDb.settingsLookup = null;
    fakeDb.copyEventLookup = null;
    fakeDb.settingsRows = [
      {
        follower_id: walletUuid(FOLLOWER),
        follower_wallet: FOLLOWER,
        leader_id: walletUuid(LEADER),
        copy_ratio_bps: 5000,
        max_per_trade_micro: 5_000_000,
        max_exposure_micro: 25_000_000,
        min_trade_micro: 100_000,
        categories: ["Crypto"],
        enabled: true,
      },
    ];
    fakeDb.exposureEvents = [];
    fakeDb.insertedTrades = [];
    fakeDb.insertedEvents = [];
    fakeDb.upsertedPositions = [];
    fakeDb.rpcCalls = [];
  });

  it("creates a copy event for a leader buy", async () => {
    const res = await postRecord(body());
    expect(res.status).toBe(201);
    const payload = (await res.json()) as { copyEventIds?: string[] };
    expect(payload.copyEventIds).toHaveLength(1);
    expect(fakeDb.insertedEvents).toHaveLength(1);
    const event = fakeDb.insertedEvents[0];
    expect(event.leader_trade_id).toBe("trade-1");
    expect(event.follower_id).toBe(walletUuid(FOLLOWER));
    expect(event.market_id).toBe(MARKET_ID);
    // 50% of the 5 mUSDC leader buy, under the 5 mUSDC max per trade.
    expect(event.proposed_amount_micro).toBe(2_500_000);
    expect(event.status).toBe("pending");
  });

  it("creates no copy event for a leader sell", async () => {
    const res = await postRecord(
      body({ direction: "yesToUsdc", amountMicro: 4_000_000, expectedOutMicro: 3_000_000 }),
    );
    expect(res.status).toBe(201);
    const payload = (await res.json()) as { copyEventIds?: string[] };
    expect(payload.copyEventIds).toHaveLength(0);
    expect(fakeDb.insertedEvents).toHaveLength(0);
    // The trade itself is still recorded.
    expect(fakeDb.insertedTrades).toHaveLength(1);
  });

  it("creates no copy event for a cross-side conversion", async () => {
    const res = await postRecord(body({ direction: "yesToNo" }));
    expect(res.status).toBe(201);
    const payload = (await res.json()) as { copyEventIds?: string[] };
    expect(payload.copyEventIds).toHaveLength(0);
    expect(fakeDb.insertedEvents).toHaveLength(0);
  });

  it("creates no copy event for a copy trade itself", async () => {
    // A valid copy trade (authorised below) creates no NEW copy events —
    // no copy-of-copy — but a forged leaderTradeId must be rejected
    // outright instead of being recorded as a copy.
    fakeDb.leaderTrade = {
      id: "11111111-1111-4111-8111-111111111111",
      wallet_id: walletUuid(LEADER),
      wallet_address: LEADER,
      market_id: MARKET_ID,
      side: "yes",
      direction: "usdcToYes",
      is_copy: false,
    };
    fakeDb.settingsLookup = { id: "setting-1" };
    // The copy trade is recorded by the FOLLOWER (their own session), not
    // the leader — the leader's trade is the thing being copied.
    const res = await postRecord(
      body({
        walletAddress: FOLLOWER,
        isCopy: true,
        leaderTradeId: "11111111-1111-4111-8111-111111111111",
      }),
      mintSessionJwt(FOLLOWER),
    );
    expect(res.status).toBe(201);
    const payload = (await res.json()) as { copyEventIds?: string[] };
    expect(payload.copyEventIds).toHaveLength(0);
    expect(fakeDb.insertedEvents).toHaveLength(0);
    expect(fakeDb.insertedTrades).toHaveLength(1);
    expect(fakeDb.insertedTrades[0].is_copy).toBe(true);
    expect(fakeDb.insertedTrades[0].leader_trade_id).toBe("11111111-1111-4111-8111-111111111111");
  });

  it("rejects a copy trade with a forged leaderTradeId (not a UUID)", async () => {
    const res = await postRecord(body({ isCopy: true, leaderTradeId: "trade-leader" }));
    expect(res.status).toBe(400);
    expect(fakeDb.insertedTrades).toHaveLength(0);
    expect(fakeDb.rpcCalls).toHaveLength(0);
  });

  it("rejects a copy trade whose leaderTradeId matches no recorded trade", async () => {
    const res = await postRecord(
      body({ isCopy: true, leaderTradeId: "22222222-2222-4222-8222-222222222222" }),
    );
    expect(res.status).toBe(400);
    expect(fakeDb.insertedTrades).toHaveLength(0);
  });

  it("creates no copy event for a buy when the follower's category does not match", async () => {
    fakeDb.settingsRows = [
      { ...fakeDb.settingsRows[0], categories: ["Sports"] },
    ];
    const res = await postRecord(body());
    expect(res.status).toBe(201);
    expect(fakeDb.insertedEvents).toHaveLength(0);
  });
});

describe("POST /api/trades/record — Finding 3 auth", () => {
  beforeEach(() => {
    fakeDb.marketRow = { market_id: MARKET_ID, category: "Crypto" };
    fakeDb.existingTrade = null;
    fakeDb.leaderTrade = null;
    fakeDb.settingsLookup = null;
    fakeDb.copyEventLookup = null;
    fakeDb.settingsRows = [];
    fakeDb.exposureEvents = [];
    fakeDb.insertedTrades = [];
    fakeDb.insertedEvents = [];
    fakeDb.upsertedPositions = [];
    fakeDb.rpcCalls = [];
  });

  it("requires a SIWS session (401 without a token)", async () => {
    const res = await postRecord(body(), null);
    expect(res.status).toBe(401);
    expect(fakeDb.insertedTrades).toHaveLength(0);
  });

  it("rejects a session for a different wallet (403)", async () => {
    const res = await postRecord(body(), mintSessionJwt(FOLLOWER));
    expect(res.status).toBe(403);
    expect(fakeDb.insertedTrades).toHaveLength(0);
  });
});
