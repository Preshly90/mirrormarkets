import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { Keypair } from "@solana/web3.js";
import { mintSessionJwt, walletUuid } from "@/lib/supabase/server";

// Regression (Phase 1 Workstream A, §3.2 + §3.3):
// - GET /api/copy/settings and GET /api/copy/opportunities used to take the
//   follower identity from a ?follower= query param with NO session — any
//   wallet's settings and copy activity were readable by anyone.
// - Both GETs now require a SIWS session and derive the follower from the
//   session wallet; a ?follower= naming another wallet is a 403.
// - Responses are shaped: settings rows carry no internal ids, and
//   opportunities carry no follower signature, idempotency key or failure
//   detail.
// - POST /api/copy/settings already required the session and enforced
//   followerWallet === session wallet; the cross-wallet rejection is pinned
//   here too.

process.env.SUPABASE_JWT_SECRET = "test-jwt-secret-for-copy-auth-tests";

const WALLET_A = Keypair.generate().publicKey.toBase58();
const WALLET_B = Keypair.generate().publicKey.toBase58();
const LEADER_L = Keypair.generate().publicKey.toBase58();
const LEADER_M = Keypair.generate().publicKey.toBase58();

const fakeDb = vi.hoisted(() => ({
  settingsRows: [] as Record<string, unknown>[],
  events: [] as Record<string, unknown>[],
  trades: [] as Record<string, unknown>[],
  markets: [] as Record<string, unknown>[],
  profiles: [] as Record<string, unknown>[],
  upserted: [] as Record<string, unknown>[],
}));

vi.mock("@/lib/supabase/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/supabase/server")>();

  class FakeQuery {
    private filters: Array<{ col: string; value: unknown }> = [];
    private inFilter: { col: string; values: unknown[] } | null = null;
    private selectCols: string[] | null = null;
    private upsertValues: Record<string, unknown> | null = null;
    constructor(private readonly table: string) {}
    select(cols?: string) {
      // Honour the column list like PostgREST does: a route that selects
      // a subset must not be able to read (or leak) the other columns.
      if (cols !== undefined) {
        this.selectCols = cols === "*" ? null : cols.split(",").map((c) => c.trim());
      }
      return this;
    }
    eq(col: string, value: unknown) {
      this.filters.push({ col, value });
      return this;
    }
    in(col: string, values: unknown[]) {
      this.inFilter = { col, values };
      return this;
    }
    order(_col: string, _opts?: unknown) {
      return this;
    }
    limit(_n: number) {
      return this;
    }
    upsert(values: Record<string, unknown>) {
      this.upsertValues = values;
      return this;
    }
    private project(row: Record<string, unknown>): Record<string, unknown> {
      if (!this.selectCols) return row;
      const out: Record<string, unknown> = {};
      for (const c of this.selectCols) out[c] = row[c];
      return out;
    }
    private rows(): Record<string, unknown>[] {
      let rows: Record<string, unknown>[] = [];
      switch (this.table) {
        case "copy_settings":
          rows = fakeDb.settingsRows;
          break;
        case "copy_events":
          rows = fakeDb.events;
          break;
        case "trades":
          rows = fakeDb.trades;
          break;
        case "markets":
          rows = fakeDb.markets;
          break;
        case "profiles":
          rows = fakeDb.profiles;
          break;
        default:
          rows = [];
      }
      for (const { col, value } of this.filters) {
        rows = rows.filter((r) => r[col] === value);
      }
      if (this.inFilter) {
        const { col, values } = this.inFilter;
        rows = rows.filter((r) => values.includes(r[col]));
      }
      return rows.map((r) => this.project(r));
    }
    // Thenable: list queries are awaited directly.
    then(resolve: (v: unknown) => void) {
      resolve({ data: this.rows(), error: null });
    }
    async single() {
      if (this.table === "copy_settings" && this.upsertValues) {
        const row = {
          id: "row-new",
          created_at: "2026-12-04T00:00:00.000Z",
          updated_at: "2026-12-04T00:00:00.000Z",
          ...this.upsertValues,
        };
        fakeDb.upserted.push(row);
        return { data: this.project(row), error: null };
      }
      return { data: null, error: null };
    }
    async maybeSingle() {
      return { data: null, error: null };
    }
  }

  const fakeClient = { from: (table: string) => new FakeQuery(table) };
  return { ...actual, getServiceClient: () => fakeClient };
});

vi.mock("@/lib/api/profiles", () => ({
  ensureProfile: vi.fn(async () => undefined),
}));

// Imported AFTER the mocks so the routes pick them up.
import { GET as GET_SETTINGS, POST as POST_SETTINGS } from "@/app/api/copy/settings/route";
import { GET as GET_OPPORTUNITIES } from "@/app/api/copy/opportunities/route";

function settingsRow(follower: string, leader: string): Record<string, unknown> {
  return {
    id: `row-${follower.slice(0, 4)}-${leader.slice(0, 4)}`,
    follower_id: walletUuid(follower),
    leader_id: walletUuid(leader),
    follower_wallet: follower,
    leader_wallet: leader,
    copy_ratio_bps: 5000,
    max_per_trade_micro: 5_000_000,
    max_exposure_micro: 25_000_000,
    min_trade_micro: 100_000,
    categories: ["Crypto"],
    enabled: true,
    created_at: "2026-12-03T00:00:00.000Z",
    updated_at: "2026-12-03T00:00:00.000Z",
  };
}

function eventRow(
  id: string,
  follower: string,
  status: string,
): Record<string, unknown> {
  return {
    id,
    leader_trade_id: "trade-leader",
    follower_id: walletUuid(follower),
    leader_id: walletUuid(LEADER_L),
    market_id: 123,
    proposed_amount_micro: 2_500_000,
    executed_amount_micro: null,
    follower_signature: "sig-secret-must-not-leak",
    status,
    idempotency_key: "idem-secret-must-not-leak",
    failure_reason: "failure-detail-must-not-leak",
    created_at: "2026-12-03T00:00:00.000Z",
    updated_at: "2026-12-03T00:00:00.000Z",
  };
}

function get(
  path: string,
  token: string | null,
  handler: (req: NextRequest) => Promise<Response>,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;
  return handler(new NextRequest(`http://localhost${path}`, { headers })).then(
    async (res) => ({ status: res.status, body: (await res.json()) as Record<string, unknown> }),
  );
}

function postSettings(
  body: Record<string, unknown>,
  token: string | null,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  return POST_SETTINGS(
    new NextRequest("http://localhost/api/copy/settings", {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    }),
  ).then(async (res) => ({
    status: res.status,
    body: (await res.json()) as Record<string, unknown>,
  }));
}

describe("GET /api/copy/settings — session-scoped reads", () => {
  beforeEach(() => {
    fakeDb.settingsRows = [
      settingsRow(WALLET_A, LEADER_L),
      settingsRow(WALLET_A, LEADER_M),
      settingsRow(WALLET_B, LEADER_L),
    ];
    fakeDb.upserted = [];
  });

  it("rejects an unauthenticated GET with 401", async () => {
    const { status } = await get(
      `/api/copy/settings?follower=${WALLET_A}`,
      null,
      GET_SETTINGS,
    );
    expect(status).toBe(401);
  });

  it("rejects a GET with a garbage token with 401", async () => {
    const { status } = await get(
      `/api/copy/settings?follower=${WALLET_A}`,
      "garbage.token.here",
      GET_SETTINGS,
    );
    expect(status).toBe(401);
  });

  it("rejects a cross-wallet read (?follower=B while signed in as A) with 403", async () => {
    const { status, body } = await get(
      `/api/copy/settings?follower=${WALLET_B}&leader=${LEADER_L}`,
      mintSessionJwt(WALLET_A),
      GET_SETTINGS,
    );
    expect(status).toBe(403);
    expect(body.error).toMatch(/only read your own/i);
  });

  it("returns only A's rows when A reads with ?follower=A — B's rows never appear", async () => {
    const { status, body } = await get(
      `/api/copy/settings?follower=${WALLET_A}`,
      mintSessionJwt(WALLET_A),
      GET_SETTINGS,
    );
    expect(status).toBe(200);
    const rows = body.settings as Record<string, unknown>[];
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.follower_wallet === WALLET_A)).toBe(true);
    expect(rows.some((r) => r.follower_wallet === WALLET_B)).toBe(false);
  });

  it("returns A's rows with no ?follower= at all (identity comes from the session)", async () => {
    const { status, body } = await get(
      "/api/copy/settings",
      mintSessionJwt(WALLET_A),
      GET_SETTINGS,
    );
    expect(status).toBe(200);
    const rows = body.settings as Record<string, unknown>[];
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.follower_wallet === WALLET_A)).toBe(true);
  });

  it("narrows to one leader within the caller's own rows with ?leader=", async () => {
    const { status, body } = await get(
      `/api/copy/settings?leader=${LEADER_M}`,
      mintSessionJwt(WALLET_A),
      GET_SETTINGS,
    );
    expect(status).toBe(200);
    const rows = body.settings as Record<string, unknown>[];
    expect(rows).toHaveLength(1);
    expect(rows[0].leader_wallet).toBe(LEADER_M);
  });

  it("does not leak internal ids: rows carry no id / follower_id / leader_id", async () => {
    const { body } = await get(
      `/api/copy/settings?follower=${WALLET_A}&leader=${LEADER_L}`,
      mintSessionJwt(WALLET_A),
      GET_SETTINGS,
    );
    const rows = body.settings as Record<string, unknown>[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).not.toHaveProperty("id");
    expect(rows[0]).not.toHaveProperty("follower_id");
    expect(rows[0]).not.toHaveProperty("leader_id");
    expect(rows[0]).toHaveProperty("follower_wallet", WALLET_A);
    expect(rows[0]).toHaveProperty("leader_wallet", LEADER_L);
    expect(rows[0]).toHaveProperty("copy_ratio_bps", 5000);
  });
});

describe("GET /api/copy/opportunities — session-scoped reads", () => {
  beforeEach(() => {
    fakeDb.events = [
      eventRow("event-a-pending", WALLET_A, "pending"),
      eventRow("event-a-executed", WALLET_A, "executed"),
      eventRow("event-b-pending", WALLET_B, "pending"),
    ];
    fakeDb.trades = [
      {
        id: "trade-leader",
        side: "yes",
        amount_micro: 5_000_000,
        wallet_address: LEADER_L,
        signature: "trade-sig-must-not-leak",
        wallet_id: walletUuid(LEADER_L),
      },
    ];
    fakeDb.markets = [
      { market_id: 123, name: "Will SOL trade above $73?", category: "Crypto", extra: "x" },
    ];
    fakeDb.profiles = [
      {
        id: walletUuid(LEADER_L),
        wallet_address: LEADER_L,
        username: "leader-a",
        display_name: "Leader A",
        bio: "bio-must-not-leak",
      },
    ];
  });

  it("rejects an unauthenticated GET with 401", async () => {
    const { status } = await get(
      `/api/copy/opportunities?follower=${WALLET_A}`,
      null,
      GET_OPPORTUNITIES,
    );
    expect(status).toBe(401);
  });

  it("rejects a cross-wallet read (?follower=B while signed in as A) with 403", async () => {
    const { status, body } = await get(
      `/api/copy/opportunities?follower=${WALLET_B}`,
      mintSessionJwt(WALLET_A),
      GET_OPPORTUNITIES,
    );
    expect(status).toBe(403);
    expect(body.error).toMatch(/only read your own/i);
  });

  it("returns only A's pending events when A reads with no ?follower=", async () => {
    const { status, body } = await get(
      "/api/copy/opportunities",
      mintSessionJwt(WALLET_A),
      GET_OPPORTUNITIES,
    );
    expect(status).toBe(200);
    const opps = body.opportunities as Record<string, unknown>[];
    expect(opps).toHaveLength(1);
    expect((opps[0].event as Record<string, unknown>).id).toBe("event-a-pending");
  });

  it("returns only A's events when A reads with ?follower=A — B's event never appears", async () => {
    const { body } = await get(
      `/api/copy/opportunities?follower=${WALLET_A}&status=pending`,
      mintSessionJwt(WALLET_A),
      GET_OPPORTUNITIES,
    );
    const opps = body.opportunities as Record<string, unknown>[];
    expect(opps).toHaveLength(1);
    expect((opps[0].event as Record<string, unknown>).id).toBe("event-a-pending");
  });

  it("respects the status filter within the caller's own events", async () => {
    const { body } = await get(
      "/api/copy/opportunities?status=executed",
      mintSessionJwt(WALLET_A),
      GET_OPPORTUNITIES,
    );
    const opps = body.opportunities as Record<string, unknown>[];
    expect(opps).toHaveLength(1);
    expect((opps[0].event as Record<string, unknown>).id).toBe("event-a-executed");
  });

  it("shapes the response: no signature, idempotency key, failure detail or internal ids", async () => {
    const { body } = await get(
      "/api/copy/opportunities",
      mintSessionJwt(WALLET_A),
      GET_OPPORTUNITIES,
    );
    const opps = body.opportunities as Record<string, unknown>[];
    expect(opps).toHaveLength(1);
    const opp = opps[0];
    const event = opp.event as Record<string, unknown>;
    expect(Object.keys(event).sort()).toEqual([
      "created_at",
      "id",
      "leader_trade_id",
      "market_id",
      "proposed_amount_micro",
      "status",
    ]);
    expect(event).not.toHaveProperty("follower_signature");
    expect(event).not.toHaveProperty("idempotency_key");
    expect(event).not.toHaveProperty("failure_reason");
    expect(event).not.toHaveProperty("executed_amount_micro");
    const trade = opp.leaderTrade as Record<string, unknown>;
    expect(Object.keys(trade).sort()).toEqual(["amount_micro", "side", "wallet_address"]);
    expect(trade).not.toHaveProperty("signature");
    const market = opp.market as Record<string, unknown>;
    expect(Object.keys(market)).toEqual(["name"]);
    const leader = opp.leader as Record<string, unknown>;
    expect(Object.keys(leader).sort()).toEqual(["display_name", "username"]);
    expect(leader.username).toBe("leader-a");
    expect(leader).not.toHaveProperty("bio");
  });
});

describe("POST /api/copy/settings — cross-wallet write still rejected", () => {
  beforeEach(() => {
    fakeDb.settingsRows = [];
    fakeDb.upserted = [];
  });

  const validBody = (follower: string, leader: string): Record<string, unknown> => ({
    followerWallet: follower,
    leaderWallet: leader,
    copyRatioBps: 5000,
    maxPerTradeMicro: 5_000_000,
    maxExposureMicro: 25_000_000,
    minTradeMicro: 100_000,
    categories: ["Crypto"],
    enabled: true,
  });

  it("rejects an unauthenticated POST with 401", async () => {
    const { status } = await postSettings(validBody(WALLET_A, LEADER_L), null);
    expect(status).toBe(401);
  });

  it("rejects a cross-wallet POST (followerWallet=B while signed in as A) with 403", async () => {
    const { status, body } = await postSettings(
      validBody(WALLET_B, LEADER_L),
      mintSessionJwt(WALLET_A),
    );
    expect(status).toBe(403);
    expect(fakeDb.upserted).toHaveLength(0);
    expect(body.error).toMatch(/follower must be the session wallet/i);
  });

  it("accepts an own-wallet POST and upserts scoped to the session wallet", async () => {
    const { status, body } = await postSettings(
      validBody(WALLET_A, LEADER_L),
      mintSessionJwt(WALLET_A),
    );
    expect(status).toBe(200);
    expect(fakeDb.upserted).toHaveLength(1);
    expect(fakeDb.upserted[0].follower_id).toBe(walletUuid(WALLET_A));
    expect(fakeDb.upserted[0].leader_id).toBe(walletUuid(LEADER_L));
    expect((body.settings as Record<string, unknown>).follower_wallet).toBe(WALLET_A);
  });
});
