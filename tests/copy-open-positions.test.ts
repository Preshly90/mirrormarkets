import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { Keypair } from "@solana/web3.js";
import { mintSessionJwt, walletUuid } from "@/lib/supabase/server";

// POST /api/copy/opportunities — copy an ALREADY-OPEN leader position:
// - The leader trade must exist (404) and be a recorded BUY: sells and
//   copies-of-copies are rejected, as is self-copy.
// - The market must still be open (resolved = false, end_ts in the future);
//   a missing markets row is indexed from the chain first, the way
//   /api/trades/record does it.
// - The follower needs ENABLED copy settings for this leader, and the
//   proposed size comes from the copy engine (ratio / max per trade /
//   remaining exposure / minimum floor), capped by the follower's on-chain
//   mUSDC balance when that balance is readable.
// - One opportunity per leader trade + follower: the POST is idempotent.
//   A pending/approved event already existing for the leader trade +
//   follower is RETURNED (200, shaped like a fresh create) instead of
//   rejected — /api/trades/record auto-creates one for every follower with
//   enabled settings, so the existing event is the common case. An
//   executed event is already copied: a clear 409. A concurrent insert
//   (23505) re-reads and returns the event the other request created.
// - On success: 201 with { opportunity } shaped exactly like one GET entry.

process.env.SUPABASE_JWT_SECRET = "test-jwt-secret-for-copy-open-positions-tests";

const FOLLOWER = Keypair.generate().publicKey.toBase58();
const LEADER = Keypair.generate().publicKey.toBase58();
const MARKET_ID = 267361431037972;

const FUTURE_END_TS = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
const PAST_END_TS = new Date(Date.now() - 60 * 60 * 1000).toISOString();

function encodeName(name: string): number[] {
  return [...new TextEncoder().encode(name)];
}

const fakeDb = vi.hoisted(() => ({
  leaderTrade: null as Record<string, unknown> | null,
  marketRow: null as Record<string, unknown> | null,
  chainMarket: null as Record<string, unknown> | null,
  settings: null as Record<string, unknown> | null,
  exposureEvents: [] as Record<string, unknown>[],
  existingEvent: null as Record<string, unknown> | null,
  // The event a racing insert (23505) re-read returns: the pre-insert
  // lookup must see null (existingEvent) while the post-race re-read sees
  // this one, so the fake counts copy_events maybeSingle calls.
  raceEvent: null as Record<string, unknown> | null,
  copyEventLookups: 0,
  leaderProfile: null as Record<string, unknown> | null,
  balanceMicro: 1_000_000_000,
  ataExists: true,
  balanceRpcThrows: false,
  insertEventError: null as { code: string; message: string } | null,
  insertedEvents: [] as Record<string, unknown>[],
  upsertedMarkets: [] as Record<string, unknown>[],
}));

vi.mock("@/lib/supabase/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/supabase/server")>();

  class FakeQuery {
    calls: string[] = [];
    private insertValues: Record<string, unknown> | null = null;
    private upsertValues: Record<string, unknown> | null = null;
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
    upsert(values: Record<string, unknown>, _opts?: Record<string, unknown>) {
      this.calls.push("upsert");
      this.upsertValues = values;
      fakeDb.upsertedMarkets.push(values);
      return this;
    }
    // Thenable: queries awaited directly (exposure list, market upsert).
    then(resolve: (v: unknown) => void) {
      if (this.table === "copy_events" && this.calls.some((c) => c.startsWith("in:"))) {
        resolve({ data: fakeDb.exposureEvents, error: null });
        return;
      }
      resolve({ data: null, error: null });
    }
    async single() {
      if (this.table === "copy_events" && this.insertValues) {
        if (fakeDb.insertEventError) {
          return { data: null, error: fakeDb.insertEventError };
        }
        const row = {
          id: "event-new",
          created_at: "2026-12-04T00:00:00.000Z",
          ...this.insertValues,
        };
        fakeDb.insertedEvents.push(row);
        return { data: row, error: null };
      }
      return { data: null, error: null };
    }
    async maybeSingle() {
      switch (this.table) {
        case "trades":
          return { data: fakeDb.leaderTrade, error: null };
        case "markets":
          return { data: fakeDb.marketRow, error: null };
        case "copy_settings":
          return { data: fakeDb.settings, error: null };
        case "copy_events":
          // Duplicate check: keyed on leader_trade_id. (The exposure
          // list is awaited directly via then(), never maybeSingle.)
          // After a racing insert the route re-reads: the second lookup
          // returns raceEvent when one is set.
          fakeDb.copyEventLookups += 1;
          if (fakeDb.copyEventLookups > 1 && fakeDb.raceEvent) {
            return { data: fakeDb.raceEvent, error: null };
          }
          return { data: fakeDb.existingEvent, error: null };
        case "profiles":
          return { data: fakeDb.leaderProfile, error: null };
        default:
          return { data: null, error: null };
      }
    }
  }

  const fakeClient = { from: (table: string) => new FakeQuery(table) };
  return { ...actual, getServiceClient: () => fakeClient };
});

vi.mock("@/lib/solana/connection", () => ({
  getConnection: () => ({
    getAccountInfo: async () => {
      if (fakeDb.balanceRpcThrows) throw new Error("rpc down");
      return fakeDb.ataExists ? {} : null;
    },
    getTokenAccountBalance: async () => {
      if (fakeDb.balanceRpcThrows) throw new Error("rpc down");
      return { value: { amount: String(fakeDb.balanceMicro) } };
    },
  }),
}));

vi.mock("@/lib/predict/client", () => ({
  getReadOnlyClient: () => ({
    marketPda: (id: number) => ({ toBase58: () => `pda-${id}` }),
    fetchMarket: async () => fakeDb.chainMarket,
  }),
}));

// Imported AFTER the mocks so the route picks them up.
import { POST } from "@/app/api/copy/opportunities/route";

function freshLeaderTrade(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "trade-leader",
    wallet_id: walletUuid(LEADER),
    wallet_address: LEADER,
    market_id: MARKET_ID,
    side: "yes",
    direction: "usdcToYes",
    amount_micro: 10_000_000,
    is_copy: false,
    ...over,
  };
}

function freshMarketRow(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    market_id: MARKET_ID,
    name: "Will SOL/USD close above $100?",
    resolved: false,
    end_ts: FUTURE_END_TS,
    ...over,
  };
}

function freshChainMarket(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: encodeName("Will SOL/USD close above $100?"),
    authority: { toBase58: () => LEADER },
    endTs: { toNumber: () => Math.floor(Date.now() / 1000) + 86_400 },
    resolved: false,
    winningSide: null,
    ...over,
  };
}

function freshSettings(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    follower_id: walletUuid(FOLLOWER),
    leader_id: walletUuid(LEADER),
    enabled: true,
    copy_ratio_bps: 5000,
    max_per_trade_micro: 5_000_000,
    min_trade_micro: 100_000,
    max_exposure_micro: 25_000_000,
    categories: ["Crypto"],
    ...over,
  };
}

function postOpportunity(
  body: Record<string, unknown>,
  token: string | null = mintSessionJwt(FOLLOWER),
): Promise<Response> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  const req = new NextRequest("http://localhost/api/copy/opportunities", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  return POST(req);
}

const BODY = { leaderTradeId: "trade-leader" };

describe("POST /api/copy/opportunities — leader trade validation", () => {
  beforeEach(() => {
    fakeDb.leaderTrade = freshLeaderTrade();
    fakeDb.marketRow = freshMarketRow();
    fakeDb.chainMarket = null;
    fakeDb.settings = freshSettings();
    fakeDb.exposureEvents = [];
    fakeDb.existingEvent = null;
    fakeDb.raceEvent = null;
    fakeDb.copyEventLookups = 0;
    fakeDb.leaderProfile = { username: "leader1", display_name: "Leader One" };
    fakeDb.balanceMicro = 1_000_000_000;
    fakeDb.ataExists = true;
    fakeDb.balanceRpcThrows = false;
    fakeDb.insertEventError = null;
    fakeDb.insertedEvents = [];
    fakeDb.upsertedMarkets = [];
  });

  it("requires a SIWS session (401 without a token)", async () => {
    const res = await postOpportunity(BODY, null);
    expect(res.status).toBe(401);
  });

  it("rejects a missing leaderTradeId", async () => {
    const res = await postOpportunity({});
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toMatch(/leaderTradeId is required/);
  });

  it("returns 404 when the leader trade row does not exist", async () => {
    fakeDb.leaderTrade = null;

    const res = await postOpportunity(BODY);
    expect(res.status).toBe(404);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toMatch(/Leader trade not found/);
    expect(fakeDb.insertedEvents).toHaveLength(0);
  });

  it("rejects a leader sell", async () => {
    fakeDb.leaderTrade = freshLeaderTrade({ direction: "yesToUsdc" });

    const res = await postOpportunity(BODY);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toMatch(/sell/);
    expect(fakeDb.insertedEvents).toHaveLength(0);
  });

  it("rejects a leader trade that is itself a copy", async () => {
    fakeDb.leaderTrade = freshLeaderTrade({ is_copy: true });

    const res = await postOpportunity(BODY);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toMatch(/copies cannot be copied/);
    expect(fakeDb.insertedEvents).toHaveLength(0);
  });

  it("rejects self-copy (the trade's wallet is the session wallet)", async () => {
    fakeDb.leaderTrade = freshLeaderTrade({
      wallet_id: walletUuid(FOLLOWER),
      wallet_address: FOLLOWER,
    });

    const res = await postOpportunity(BODY);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toMatch(/own trade/);
    expect(fakeDb.insertedEvents).toHaveLength(0);
  });
});

describe("POST /api/copy/opportunities — market must still be open", () => {
  beforeEach(() => {
    fakeDb.leaderTrade = freshLeaderTrade();
    fakeDb.marketRow = freshMarketRow();
    fakeDb.chainMarket = null;
    fakeDb.settings = freshSettings();
    fakeDb.exposureEvents = [];
    fakeDb.existingEvent = null;
    fakeDb.raceEvent = null;
    fakeDb.copyEventLookups = 0;
    fakeDb.leaderProfile = { username: "leader1", display_name: "Leader One" };
    fakeDb.balanceMicro = 1_000_000_000;
    fakeDb.ataExists = true;
    fakeDb.balanceRpcThrows = false;
    fakeDb.insertEventError = null;
    fakeDb.insertedEvents = [];
    fakeDb.upsertedMarkets = [];
  });

  it("rejects a resolved market", async () => {
    fakeDb.marketRow = freshMarketRow({ resolved: true });

    const res = await postOpportunity(BODY);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toMatch(/resolved/);
    expect(fakeDb.insertedEvents).toHaveLength(0);
  });

  it("rejects an expired market (end_ts in the past)", async () => {
    fakeDb.marketRow = freshMarketRow({ end_ts: PAST_END_TS });

    const res = await postOpportunity(BODY);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toMatch(/expired/);
    expect(fakeDb.insertedEvents).toHaveLength(0);
  });

  it("rejects when the market row is missing and the market is not on-chain", async () => {
    fakeDb.marketRow = null;
    fakeDb.chainMarket = null;

    const res = await postOpportunity(BODY);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toMatch(/not found on-chain/);
    expect(fakeDb.insertedEvents).toHaveLength(0);
  });

  it("indexes the market from the chain when the row is missing, then creates the opportunity", async () => {
    fakeDb.marketRow = null;
    fakeDb.chainMarket = freshChainMarket();

    const res = await postOpportunity(BODY);
    expect(res.status).toBe(201);
    expect(fakeDb.upsertedMarkets).toHaveLength(1);
    expect(fakeDb.upsertedMarkets[0].market_id).toBe(MARKET_ID);
    expect(fakeDb.upsertedMarkets[0].name).toBe("Will SOL/USD close above $100?");
    expect(fakeDb.upsertedMarkets[0].category).toBe("Crypto");
    expect(fakeDb.insertedEvents).toHaveLength(1);
    const body = (await res.json()) as {
      opportunity?: { market?: { name?: string } };
    };
    expect(body.opportunity?.market?.name).toBe("Will SOL/USD close above $100?");
  });

  it("rejects when the chain-indexed market is resolved", async () => {
    fakeDb.marketRow = null;
    fakeDb.chainMarket = freshChainMarket({ resolved: true });

    const res = await postOpportunity(BODY);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toMatch(/resolved/);
    expect(fakeDb.insertedEvents).toHaveLength(0);
  });

  it("rejects when the chain-indexed market has expired", async () => {
    fakeDb.marketRow = null;
    fakeDb.chainMarket = freshChainMarket({
      endTs: { toNumber: () => Math.floor(Date.now() / 1000) - 3600 },
    });

    const res = await postOpportunity(BODY);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toMatch(/expired/);
    expect(fakeDb.insertedEvents).toHaveLength(0);
  });
});

describe("POST /api/copy/opportunities — settings and sizing", () => {
  beforeEach(() => {
    fakeDb.leaderTrade = freshLeaderTrade();
    fakeDb.marketRow = freshMarketRow();
    fakeDb.chainMarket = null;
    fakeDb.settings = freshSettings();
    fakeDb.exposureEvents = [];
    fakeDb.existingEvent = null;
    fakeDb.raceEvent = null;
    fakeDb.copyEventLookups = 0;
    fakeDb.leaderProfile = { username: "leader1", display_name: "Leader One" };
    fakeDb.balanceMicro = 1_000_000_000;
    fakeDb.ataExists = true;
    fakeDb.balanceRpcThrows = false;
    fakeDb.insertEventError = null;
    fakeDb.insertedEvents = [];
    fakeDb.upsertedMarkets = [];
  });

  it("rejects when there are no enabled copy settings for this leader", async () => {
    fakeDb.settings = null;

    const res = await postOpportunity(BODY);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toMatch(/not enabled/);
    expect(fakeDb.insertedEvents).toHaveLength(0);
  });

  it("rejects when the proposed size is below the minimum trade", async () => {
    // Leader 100k micro at 50% -> 50k proposed, below the 100k minimum.
    fakeDb.leaderTrade = freshLeaderTrade({ amount_micro: 100_000 });

    const res = await postOpportunity(BODY);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toMatch(/below the minimum trade/);
    expect(fakeDb.insertedEvents).toHaveLength(0);
  });

  it("rejects when the proposed size exceeds the follower's mUSDC balance", async () => {
    // Leader 10m at 50% -> 5m proposed; balance only 1m.
    fakeDb.balanceMicro = 1_000_000;

    const res = await postOpportunity(BODY);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toMatch(/Insufficient mUSDC balance/);
    expect(fakeDb.insertedEvents).toHaveLength(0);
  });

  it("rejects when the follower has no mUSDC token account yet (balance 0)", async () => {
    fakeDb.ataExists = false;

    const res = await postOpportunity(BODY);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toMatch(/Insufficient mUSDC balance/);
  });

  it("skips the balance check when the balance cannot be read (RPC failure)", async () => {
    fakeDb.balanceRpcThrows = true;

    const res = await postOpportunity(BODY);
    expect(res.status).toBe(201);
    expect(fakeDb.insertedEvents).toHaveLength(1);
  });

  it.each([
    {
      name: "ratio cap: 50% of a 10m leader buy",
      leaderAmount: 10_000_000,
      ratioBps: 5000,
      maxPerTrade: 5_000_000,
      maxExposure: 25_000_000,
      exposure: [] as Record<string, unknown>[],
      expected: 5_000_000,
    },
    {
      name: "max per trade cap: 50% of 20m would be 10m, capped at 5m",
      leaderAmount: 20_000_000,
      ratioBps: 5000,
      maxPerTrade: 5_000_000,
      maxExposure: 25_000_000,
      exposure: [] as Record<string, unknown>[],
      expected: 5_000_000,
    },
    {
      name: "remaining exposure cap: 23m already committed of 25m max",
      leaderAmount: 10_000_000,
      ratioBps: 5000,
      maxPerTrade: 5_000_000,
      maxExposure: 25_000_000,
      exposure: [
        { proposed_amount_micro: 23_000_000, executed_amount_micro: null, status: "pending" },
      ],
      expected: 2_000_000,
    },
    {
      name: "executed events count at their executed amount",
      leaderAmount: 10_000_000,
      ratioBps: 5000,
      maxPerTrade: 5_000_000,
      maxExposure: 25_000_000,
      exposure: [
        {
          proposed_amount_micro: 5_000_000,
          executed_amount_micro: 3_000_000,
          status: "executed",
        },
        { proposed_amount_micro: 20_000_000, executed_amount_micro: null, status: "pending" },
      ],
      expected: 2_000_000,
    },
    {
      name: "lower ratio: 25% of a 10m leader buy",
      leaderAmount: 10_000_000,
      ratioBps: 2500,
      maxPerTrade: 5_000_000,
      maxExposure: 25_000_000,
      exposure: [] as Record<string, unknown>[],
      expected: 2_500_000,
    },
  ])("sizes by the copy engine — $name", async (c) => {
    fakeDb.leaderTrade = freshLeaderTrade({ amount_micro: c.leaderAmount });
    fakeDb.settings = freshSettings({
      copy_ratio_bps: c.ratioBps,
      max_per_trade_micro: c.maxPerTrade,
      max_exposure_micro: c.maxExposure,
    });
    fakeDb.exposureEvents = c.exposure;

    const res = await postOpportunity(BODY);
    expect(res.status).toBe(201);
    expect(fakeDb.insertedEvents).toHaveLength(1);
    expect(fakeDb.insertedEvents[0].proposed_amount_micro).toBe(c.expected);
  });

  it("rejects when exposure is exhausted (proposed 0, below the minimum)", async () => {
    fakeDb.exposureEvents = [
      { proposed_amount_micro: 25_000_000, executed_amount_micro: null, status: "pending" },
    ];

    const res = await postOpportunity(BODY);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toMatch(/below the minimum trade/);
    expect(fakeDb.insertedEvents).toHaveLength(0);
  });
});

describe("POST /api/copy/opportunities — duplicates and success shape", () => {
  beforeEach(() => {
    fakeDb.leaderTrade = freshLeaderTrade();
    fakeDb.marketRow = freshMarketRow();
    fakeDb.chainMarket = null;
    fakeDb.settings = freshSettings();
    fakeDb.exposureEvents = [];
    fakeDb.existingEvent = null;
    fakeDb.raceEvent = null;
    fakeDb.copyEventLookups = 0;
    fakeDb.leaderProfile = { username: "leader1", display_name: "Leader One" };
    fakeDb.balanceMicro = 1_000_000_000;
    fakeDb.ataExists = true;
    fakeDb.balanceRpcThrows = false;
    fakeDb.insertEventError = null;
    fakeDb.insertedEvents = [];
    fakeDb.upsertedMarkets = [];
  });

  function freshExistingEvent(over: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      id: "event-existing",
      leader_trade_id: "trade-leader",
      market_id: MARKET_ID,
      proposed_amount_micro: 5_000_000,
      status: "pending",
      created_at: "2026-12-04T00:00:00.000Z",
      ...over,
    };
  }

  it("returns the existing pending opportunity (200, same id) instead of rejecting", async () => {
    fakeDb.existingEvent = freshExistingEvent();

    const res = await postOpportunity(BODY);
    expect(res.status).toBe(200);
    expect(fakeDb.insertedEvents).toHaveLength(0);
    const body = (await res.json()) as {
      opportunity?: {
        event?: Record<string, unknown>;
        leaderTrade?: Record<string, unknown>;
        market?: Record<string, unknown>;
        leader?: Record<string, unknown>;
      };
    };
    // Shaped exactly like a fresh create / one GET entry.
    expect(body.opportunity?.event).toEqual({
      id: "event-existing",
      leader_trade_id: "trade-leader",
      market_id: MARKET_ID,
      proposed_amount_micro: 5_000_000,
      status: "pending",
      created_at: "2026-12-04T00:00:00.000Z",
    });
    expect(body.opportunity?.leaderTrade).toEqual({
      side: "yes",
      amount_micro: 10_000_000,
      wallet_address: LEADER,
    });
    expect(body.opportunity?.market).toEqual({ name: "Will SOL/USD close above $100?" });
    expect(body.opportunity?.leader).toEqual({ username: "leader1", display_name: "Leader One" });
  });

  it("returns the existing approved opportunity (200) so the modal can open on it", async () => {
    fakeDb.existingEvent = freshExistingEvent({ id: "event-approved", status: "approved" });

    const res = await postOpportunity(BODY);
    expect(res.status).toBe(200);
    expect(fakeDb.insertedEvents).toHaveLength(0);
    const body = (await res.json()) as {
      opportunity?: { event?: { id?: string; status?: string } };
    };
    expect(body.opportunity?.event?.id).toBe("event-approved");
    expect(body.opportunity?.event?.status).toBe("approved");
  });

  it("returns 409 with a clear already-copied message for an executed event", async () => {
    fakeDb.existingEvent = freshExistingEvent({ id: "event-executed", status: "executed" });

    const res = await postOpportunity(BODY);
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toMatch(/already copied/);
    expect(fakeDb.insertedEvents).toHaveLength(0);
  });

  it("returns the existing pending event even when re-sizing would now reject (exposure exhausted)", async () => {
    // The event was sized when created; re-sizing would count it against
    // its own exposure and reject below the minimum — the lookup skips
    // sizing, so the follower still gets their opportunity back.
    fakeDb.existingEvent = freshExistingEvent();
    fakeDb.exposureEvents = [
      { proposed_amount_micro: 25_000_000, executed_amount_micro: null, status: "pending" },
    ];

    const res = await postOpportunity(BODY);
    expect(res.status).toBe(200);
    expect(fakeDb.insertedEvents).toHaveLength(0);
  });

  it("still rejects when copy settings are now disabled, even with an existing event", async () => {
    // The duplicate lookup sits after the settings check: disabled
    // settings still reject, so an event cannot be reopened after the
    // follower turned copying off for this leader.
    fakeDb.existingEvent = freshExistingEvent();
    fakeDb.settings = null;

    const res = await postOpportunity(BODY);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toMatch(/not enabled/);
    expect(fakeDb.insertedEvents).toHaveLength(0);
  });

  it("returns the raced event (200) when the insert hits a unique violation", async () => {
    fakeDb.insertEventError = { code: "23505", message: "duplicate key" };
    fakeDb.raceEvent = freshExistingEvent({ id: "event-raced" });

    const res = await postOpportunity(BODY);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      opportunity?: { event?: { id?: string } };
    };
    expect(body.opportunity?.event?.id).toBe("event-raced");
    expect(fakeDb.insertedEvents).toHaveLength(0);
  });

  it("returns 409 when the raced event was already executed", async () => {
    fakeDb.insertEventError = { code: "23505", message: "duplicate key" };
    fakeDb.raceEvent = freshExistingEvent({ id: "event-raced", status: "executed" });

    const res = await postOpportunity(BODY);
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toMatch(/already copied/);
  });

  it("creates exactly one pending opportunity with the expected proposed amount", async () => {
    const res = await postOpportunity(BODY);
    expect(res.status).toBe(201);
    expect(fakeDb.insertedEvents).toHaveLength(1);
    const row = fakeDb.insertedEvents[0];
    expect(row.leader_trade_id).toBe("trade-leader");
    expect(row.follower_id).toBe(walletUuid(FOLLOWER));
    expect(row.leader_id).toBe(walletUuid(LEADER));
    expect(row.market_id).toBe(MARKET_ID);
    expect(row.proposed_amount_micro).toBe(5_000_000);
    expect(row.status).toBe("pending");
    expect(row.idempotency_key).toBe(`trade-leader:${walletUuid(FOLLOWER)}`);

    const body = (await res.json()) as {
      opportunity?: {
        event?: Record<string, unknown>;
        leaderTrade?: Record<string, unknown>;
        market?: Record<string, unknown>;
        leader?: Record<string, unknown>;
      };
    };
    // Shaped exactly like one GET /api/copy/opportunities entry.
    expect(body.opportunity?.event).toEqual({
      id: "event-new",
      leader_trade_id: "trade-leader",
      market_id: MARKET_ID,
      proposed_amount_micro: 5_000_000,
      status: "pending",
      created_at: "2026-12-04T00:00:00.000Z",
    });
    expect(body.opportunity?.leaderTrade).toEqual({
      side: "yes",
      amount_micro: 10_000_000,
      wallet_address: LEADER,
    });
    expect(body.opportunity?.market).toEqual({ name: "Will SOL/USD close above $100?" });
    expect(body.opportunity?.leader).toEqual({ username: "leader1", display_name: "Leader One" });
  });

  it("returns a null leader when the leader has no profile row", async () => {
    fakeDb.leaderProfile = null;

    const res = await postOpportunity(BODY);
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      opportunity?: { leader?: unknown };
    };
    expect(body.opportunity?.leader).toBeNull();
  });
});
