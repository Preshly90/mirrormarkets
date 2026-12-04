/**
 * Regression tests for Workstream B (trade ledger):
 * - The record route stores VERIFIED on-chain amounts, never client
 *   claims: a body that lies about expectedOutMicro / feeMicro / priceBps
 *   changes nothing stored.
 * - Copy attribution is validated server-side: a forged leaderTradeId is
 *   rejected; a valid copy needs a leader buy + a server-side copy
 *   instruction (enabled copy_settings row or a copy_event).
 * - Unsafe integers are rejected for every numeric body field.
 * - Duplicate signatures return the existing row without writing.
 * - The ledger write is one atomic RPC: when it fails, no trade row,
 *   position or copy event survives (no partial ledger).
 * - Cross-side swaps (yesToNo/noToYes) are recorded but touch no
 *   position and create no copy events.
 *
 * The fake Supabase client simulates public.record_trade (migration 0007)
 * transactionally: on an injected RPC error it writes nothing, mirroring
 * the real function's all-or-nothing behaviour.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { Keypair } from "@solana/web3.js";
import { mintSessionJwt, walletUuid } from "@/lib/supabase/server";

process.env.SUPABASE_JWT_SECRET = "test-jwt-secret-for-trades-ledger-tests";

const LEADER = Keypair.generate().publicKey.toBase58();
const FOLLOWER = Keypair.generate().publicKey.toBase58();
const MARKET_ID = 267361431037972;
const LEADER_TRADE_ID = "11111111-1111-4111-8111-111111111111";

const fakeDb = vi.hoisted(() => ({
  marketRow: null as Record<string, unknown> | null,
  existingTrade: null as Record<string, unknown> | null,
  leaderTrade: null as Record<string, unknown> | null,
  settingsLookup: null as Record<string, unknown> | null,
  copyEventLookup: null as Record<string, unknown> | null,
  settingsRows: [] as Record<string, unknown>[],
  exposureEvents: [] as Record<string, unknown>[],
  positionRow: null as Record<string, unknown> | null,
  insertedTrades: [] as Record<string, unknown>[],
  insertedEvents: [] as Record<string, unknown>[],
  positions: [] as Record<string, unknown>[],
  rpcCalls: [] as { name: string; params: Record<string, unknown> }[],
  rpcError: null as { message: string } | null,
}));

vi.mock("@/lib/supabase/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/supabase/server")>();

  class FakeQuery {
    calls: string[] = [];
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
    upsert() {
      return this;
    }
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
    async maybeSingle() {
      switch (this.table) {
        case "trades":
          if (this.calls.some((c) => c.startsWith("eq:id:"))) {
            return { data: fakeDb.leaderTrade, error: null };
          }
          return { data: fakeDb.existingTrade, error: null };
        case "markets":
          return { data: fakeDb.marketRow, error: null };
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
   * Faithful-enough simulation of public.record_trade: trade insert +
   * position update + copy-event inserts, applied together, or — when
   * fakeDb.rpcError is set — nothing at all (the real function rolls the
   * whole transaction back on any failure).
   */
  async function fakeRpc(name: string, params: Record<string, unknown>) {
    fakeDb.rpcCalls.push({ name, params });
    if (name !== "record_trade") {
      return { data: null, error: { message: `unknown function ${name}` } };
    }
    if (fakeDb.rpcError) return { data: null, error: fakeDb.rpcError };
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
    // Position math, mirroring migration 0007 (buys/sells only).
    const direction = params.p_direction as string;
    const side = params.p_side as string;
    const out = params.p_expected_out_micro as number;
    const amount = params.p_amount_micro as number;
    const priceBps = params.p_price_bps as number | null;
    if (direction === "usdcToYes" || direction === "usdcToNo") {
      const prev = fakeDb.positionRow ?? {
        yes_balance_micro: 0,
        no_balance_micro: 0,
        cost_basis_micro: 0,
        avg_entry_price_bps: null,
        realized_pnl_micro: 0,
      };
      const yes = (prev.yes_balance_micro as number) + (side === "yes" ? out : 0);
      const no = (prev.no_balance_micro as number) + (side === "no" ? out : 0);
      const cost = (prev.cost_basis_micro as number) + amount;
      const total = yes + no;
      const row = {
        wallet_id: params.p_wallet_id,
        market_id: params.p_market_id,
        side,
        yes_balance_micro: yes,
        no_balance_micro: no,
        cost_basis_micro: cost,
        avg_entry_price_bps:
          total > 0 && priceBps !== null
            ? Math.round((cost / total) * 10_000)
            : (prev.avg_entry_price_bps as number | null),
        realized_pnl_micro: prev.realized_pnl_micro as number,
      };
      fakeDb.positions.push(row);
      fakeDb.positionRow = row;
    } else if (
      (direction === "yesToUsdc" || direction === "noToUsdc") &&
      fakeDb.positionRow
    ) {
      const prev = fakeDb.positionRow;
      const balanceBefore =
        side === "yes" ? (prev.yes_balance_micro as number) : (prev.no_balance_micro as number);
      const sold = Math.min(amount, balanceBefore);
      const costRemoved =
        balanceBefore > 0
          ? Math.round(((prev.cost_basis_micro as number) * sold) / balanceBefore)
          : 0;
      const row = {
        ...prev,
        yes_balance_micro:
          side === "yes" ? balanceBefore - sold : (prev.yes_balance_micro as number),
        no_balance_micro:
          side === "no" ? balanceBefore - sold : (prev.no_balance_micro as number),
        cost_basis_micro: Math.max((prev.cost_basis_micro as number) - costRemoved, 0),
        realized_pnl_micro: (prev.realized_pnl_micro as number) + out - costRemoved,
      };
      fakeDb.positions.push(row);
      fakeDb.positionRow = row;
    }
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
  // VERIFIED on-chain deltas: the record route must store these, whatever
  // the request body claims. Buy of 5 mUSDC returns 4.5M tokens, a sell of
  // 4M tokens returns 3M mUSDC, a cross-side swap returns 4M tokens.
  verifyTransaction: vi.fn(
    async (
      _connection: unknown,
      _signature: string,
      opts?: { expected?: { amountMicro?: number; direction?: string } },
    ) => {
      const amountMicro = opts?.expected?.amountMicro ?? 5_000_000;
      const direction = opts?.expected?.direction ?? "usdcToYes";
      const outputMicro =
        direction === "yesToUsdc" || direction === "noToUsdc"
          ? 3_000_000
          : direction === "yesToNo" || direction === "noToYes"
            ? 4_000_000
            : 4_500_000;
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

import { verifyTransaction } from "@/lib/predict/verify";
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

/** The body LIES: the quote said 99M out, fee 999,999,999, price 9999. */
function body(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    signature: "sig-ledger-1",
    walletAddress: LEADER,
    marketId: MARKET_ID,
    side: "yes",
    direction: "usdcToYes",
    amountMicro: 5_000_000,
    expectedOutMicro: 99_000_000,
    feeMicro: 999_999_999,
    priceBps: 9999,
    isCopy: false,
    ...over,
  };
}

function leaderTrade(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: LEADER_TRADE_ID,
    wallet_id: walletUuid(LEADER),
    wallet_address: LEADER,
    market_id: MARKET_ID,
    side: "yes",
    direction: "usdcToYes",
    is_copy: false,
    ...over,
  };
}

function resetDb() {
  fakeDb.marketRow = { market_id: MARKET_ID, category: "Crypto" };
  fakeDb.existingTrade = null;
  fakeDb.leaderTrade = null;
  fakeDb.settingsLookup = null;
  fakeDb.copyEventLookup = null;
  fakeDb.settingsRows = [];
  fakeDb.exposureEvents = [];
  fakeDb.positionRow = null;
  fakeDb.insertedTrades = [];
  fakeDb.insertedEvents = [];
  fakeDb.positions = [];
  fakeDb.rpcCalls = [];
  fakeDb.rpcError = null;
}

describe("POST /api/trades/record — verified amounts, not client claims", () => {
  beforeEach(resetDb);

  it("happy path: stored amounts equal the verified on-chain deltas", async () => {
    const res = await postRecord(body());
    expect(res.status).toBe(201);
    const payload = (await res.json()) as {
      trade: Record<string, unknown>;
      copyEventIds: string[];
      created: boolean;
    };
    expect(payload.created).toBe(true);
    // The body's lies (99M out, fee 999,999,999, price 9999) are ignored.
    expect(payload.trade.expected_out_micro).toBe(4_500_000);
    expect(payload.trade.fee_micro).toBeNull();
    // Buy price from verified deltas: 5,000,000 / 4,500,000 * 10,000 = 11111.
    expect(payload.trade.price_bps).toBe(11_111);
    expect(payload.trade.amount_micro).toBe(5_000_000);
    // The RPC received the verified numbers, not the body numbers.
    expect(fakeDb.rpcCalls).toHaveLength(1);
    const params = fakeDb.rpcCalls[0].params;
    expect(params.p_expected_out_micro).toBe(4_500_000);
    expect(params.p_fee_micro).toBeNull();
    expect(params.p_price_bps).toBe(11_111);
    // Position from verified deltas: 4.5M YES tokens at 5M cost.
    expect(fakeDb.positions).toHaveLength(1);
    expect(fakeDb.positions[0]).toMatchObject({
      yes_balance_micro: 4_500_000,
      no_balance_micro: 0,
      cost_basis_micro: 5_000_000,
      avg_entry_price_bps: 11_111,
    });
  });

  it("ignores a forged fee and a forged price on a sell, and realises P&L from verified out", async () => {
    fakeDb.positionRow = {
      yes_balance_micro: 10_000_000,
      no_balance_micro: 0,
      cost_basis_micro: 9_000_000,
      avg_entry_price_bps: 9000,
      realized_pnl_micro: 0,
    };
    const res = await postRecord(
      body({
        signature: "sig-ledger-sell",
        direction: "yesToUsdc",
        amountMicro: 4_000_000,
        expectedOutMicro: 99_000_000,
        feeMicro: 1,
        priceBps: 100,
      }),
    );
    expect(res.status).toBe(201);
    const payload = (await res.json()) as { trade: Record<string, unknown> };
    // Verified sell proceeds are 3M mUSDC, not the claimed 99M.
    expect(payload.trade.expected_out_micro).toBe(3_000_000);
    expect(payload.trade.fee_micro).toBeNull();
    // Sell price from verified deltas: 3,000,000 / 4,000,000 * 10,000 = 7500.
    expect(payload.trade.price_bps).toBe(7500);
    // Sold 4M of 10M; cost removed 9M * 4/10 = 3.6M; realised 3M - 3.6M.
    expect(fakeDb.positions).toHaveLength(1);
    expect(fakeDb.positions[0]).toMatchObject({
      yes_balance_micro: 6_000_000,
      cost_basis_micro: 5_400_000,
      realized_pnl_micro: -600_000,
    });
  });

  it("refuses to record when the verifier returns no swap deltas", async () => {
    vi.mocked(verifyTransaction).mockResolvedValueOnce({ ok: true, slot: 123 });
    const res = await postRecord(body());
    expect(res.status).toBe(500);
    expect(fakeDb.insertedTrades).toHaveLength(0);
    expect(fakeDb.rpcCalls).toHaveLength(0);
  });

  it("records nothing when verification fails", async () => {
    vi.mocked(verifyTransaction).mockResolvedValueOnce({
      ok: false,
      error: "Transaction not found on devnet",
    });
    const res = await postRecord(body());
    expect(res.status).toBe(400);
    expect(fakeDb.insertedTrades).toHaveLength(0);
    expect(fakeDb.rpcCalls).toHaveLength(0);
  });
});

describe("POST /api/trades/record — unsafe integers rejected", () => {
  beforeEach(resetDb);

  it("rejects amountMicro above Number.MAX_SAFE_INTEGER", async () => {
    const res = await postRecord(body({ amountMicro: 9007199254740992 }));
    expect(res.status).toBe(400);
    expect(fakeDb.rpcCalls).toHaveLength(0);
  });

  it("rejects a non-integer amountMicro", async () => {
    const res = await postRecord(body({ amountMicro: 5_000_000.5 }));
    expect(res.status).toBe(400);
  });

  it("rejects an unsafe marketId", async () => {
    const res = await postRecord(body({ marketId: 9007199254740992 }));
    expect(res.status).toBe(400);
  });

  it("rejects an unsafe client-supplied expectedOutMicro even though it is ignored", async () => {
    const res = await postRecord(body({ expectedOutMicro: 9007199254740992 }));
    expect(res.status).toBe(400);
    expect(fakeDb.rpcCalls).toHaveLength(0);
  });

  it("rejects an unsafe client-supplied feeMicro / priceBps", async () => {
    const feeRes = await postRecord(body({ feeMicro: 9007199254740992 }));
    expect(feeRes.status).toBe(400);
    const priceRes = await postRecord(body({ priceBps: 9007199254740992 }));
    expect(priceRes.status).toBe(400);
  });

  it("accepts an integer-string amountMicro (legacy Number() coercion)", async () => {
    const res = await postRecord(body({ amountMicro: "5000000" }));
    expect(res.status).toBe(201);
    expect(fakeDb.insertedTrades[0].amount_micro).toBe(5_000_000);
  });
});

describe("POST /api/trades/record — duplicate signature", () => {
  beforeEach(resetDb);

  it("returns the existing row and writes nothing", async () => {
    const existing = { id: "trade-old", signature: "sig-ledger-1", amount_micro: 5_000_000 };
    fakeDb.existingTrade = existing;
    const res = await postRecord(body());
    expect(res.status).toBe(200);
    const payload = (await res.json()) as {
      trade: Record<string, unknown>;
      copyEventIds: string[];
      created: boolean;
    };
    expect(payload.trade).toEqual(existing);
    expect(payload.created).toBe(false);
    expect(payload.copyEventIds).toHaveLength(0);
    expect(fakeDb.rpcCalls).toHaveLength(0);
    expect(fakeDb.insertedTrades).toHaveLength(0);
  });
});

describe("POST /api/trades/record — atomic ledger write", () => {
  beforeEach(resetDb);

  it("leaves no partial ledger when the RPC (position write) fails", async () => {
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
    fakeDb.rpcError = { message: "position upsert failed" };
    const res = await postRecord(body());
    expect(res.status).toBe(500);
    // The atomic RPC rolled everything back: no trade, no position, no
    // copy event — even though a copy event was proposed for this buy.
    expect(fakeDb.insertedTrades).toHaveLength(0);
    expect(fakeDb.positions).toHaveLength(0);
    expect(fakeDb.insertedEvents).toHaveLength(0);
  });

  it("writes trade + position + copy events together on success", async () => {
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
    const res = await postRecord(body());
    expect(res.status).toBe(201);
    const payload = (await res.json()) as { copyEventIds: string[] };
    expect(payload.copyEventIds).toHaveLength(1);
    expect(fakeDb.insertedTrades).toHaveLength(1);
    expect(fakeDb.positions).toHaveLength(1);
    expect(fakeDb.insertedEvents).toHaveLength(1);
    expect(fakeDb.insertedEvents[0].proposed_amount_micro).toBe(2_500_000);
    expect(fakeDb.insertedEvents[0].idempotency_key).toBe(
      `trade-1:${walletUuid(FOLLOWER)}`,
    );
  });
});

describe("POST /api/trades/record — copy attribution", () => {
  beforeEach(resetDb);

  function copyBody(over: Record<string, unknown> = {}) {
    return body({
      signature: "sig-ledger-copy",
      walletAddress: FOLLOWER,
      isCopy: true,
      leaderTradeId: LEADER_TRADE_ID,
      ...over,
    });
  }

  it("rejects a forged leaderTradeId (no such trade)", async () => {
    const res = await postRecord(copyBody(), mintSessionJwt(FOLLOWER));
    expect(res.status).toBe(400);
    expect(fakeDb.insertedTrades).toHaveLength(0);
  });

  it("rejects a leader trade that is itself a copy", async () => {
    fakeDb.leaderTrade = leaderTrade({ is_copy: true });
    fakeDb.settingsLookup = { id: "setting-1" };
    const res = await postRecord(copyBody(), mintSessionJwt(FOLLOWER));
    expect(res.status).toBe(400);
    expect(fakeDb.insertedTrades).toHaveLength(0);
  });

  it("rejects a leader trade that is a sell (only buys can be copied)", async () => {
    fakeDb.leaderTrade = leaderTrade({ direction: "yesToUsdc" });
    fakeDb.settingsLookup = { id: "setting-1" };
    const res = await postRecord(copyBody(), mintSessionJwt(FOLLOWER));
    expect(res.status).toBe(400);
    expect(fakeDb.insertedTrades).toHaveLength(0);
  });

  it("rejects a copy with no server-side copy instruction", async () => {
    fakeDb.leaderTrade = leaderTrade();
    const res = await postRecord(copyBody(), mintSessionJwt(FOLLOWER));
    expect(res.status).toBe(400);
    expect(fakeDb.insertedTrades).toHaveLength(0);
  });

  it("rejects a copy of the caller's own trade", async () => {
    fakeDb.leaderTrade = leaderTrade({
      wallet_id: walletUuid(FOLLOWER),
      wallet_address: FOLLOWER,
    });
    fakeDb.settingsLookup = { id: "setting-1" };
    const res = await postRecord(copyBody(), mintSessionJwt(FOLLOWER));
    expect(res.status).toBe(400);
    expect(fakeDb.insertedTrades).toHaveLength(0);
  });

  it("accepts a valid copy authorised by a copy_event (no settings row)", async () => {
    fakeDb.leaderTrade = leaderTrade();
    fakeDb.copyEventLookup = { id: "event-pending" };
    const res = await postRecord(copyBody(), mintSessionJwt(FOLLOWER));
    expect(res.status).toBe(201);
    const payload = (await res.json()) as { trade: Record<string, unknown> };
    expect(payload.trade.is_copy).toBe(true);
    expect(payload.trade.leader_trade_id).toBe(LEADER_TRADE_ID);
    // A copy trade creates no new copy events (no copy-of-copy).
    expect(fakeDb.insertedEvents).toHaveLength(0);
  });

  it("accepts a valid copy authorised by an enabled copy_settings row", async () => {
    fakeDb.leaderTrade = leaderTrade();
    fakeDb.settingsLookup = { id: "setting-1" };
    const res = await postRecord(copyBody(), mintSessionJwt(FOLLOWER));
    expect(res.status).toBe(201);
    expect(fakeDb.insertedTrades[0].leader_trade_id).toBe(LEADER_TRADE_ID);
  });

  it("drops a leaderTradeId on a non-copy trade instead of storing it", async () => {
    const res = await postRecord(body({ leaderTradeId: LEADER_TRADE_ID }));
    expect(res.status).toBe(201);
    expect(fakeDb.insertedTrades[0].leader_trade_id).toBeNull();
  });
});

describe("POST /api/trades/record — cross-side swaps", () => {
  beforeEach(resetDb);

  it("records a yesToNo swap with verified output but no position or copy impact", async () => {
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
    const res = await postRecord(
      body({ signature: "sig-ledger-cross", direction: "yesToNo" }),
    );
    expect(res.status).toBe(201);
    const payload = (await res.json()) as {
      trade: Record<string, unknown>;
      copyEventIds: string[];
    };
    expect(payload.trade.direction).toBe("yesToNo");
    // Verified output (4M NO tokens), not the body's claimed 99M.
    expect(payload.trade.expected_out_micro).toBe(4_000_000);
    // No mUSDC leg, so no price in mUSDC-per-token units.
    expect(payload.trade.price_bps).toBeNull();
    // Explicitly pinned: no position row, no copy event.
    expect(fakeDb.positions).toHaveLength(0);
    expect(payload.copyEventIds).toHaveLength(0);
    expect(fakeDb.insertedEvents).toHaveLength(0);
    expect(fakeDb.rpcCalls[0].params.p_copy_events).toBeNull();
  });

  it("records a noToYes swap the same way", async () => {
    const res = await postRecord(
      body({ signature: "sig-ledger-cross2", side: "no", direction: "noToYes" }),
    );
    expect(res.status).toBe(201);
    const payload = (await res.json()) as { trade: Record<string, unknown> };
    expect(payload.trade.expected_out_micro).toBe(4_000_000);
    expect(payload.trade.price_bps).toBeNull();
    expect(fakeDb.positions).toHaveLength(0);
  });

  it("a sell with no position row records the trade and changes no position", async () => {
    const res = await postRecord(
      body({ signature: "sig-ledger-sell-nopos", direction: "yesToUsdc", amountMicro: 4_000_000 }),
    );
    expect(res.status).toBe(201);
    expect(fakeDb.positions).toHaveLength(0);
    expect(fakeDb.insertedTrades).toHaveLength(1);
  });
});
