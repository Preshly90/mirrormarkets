import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { Keypair, PublicKey } from "@solana/web3.js";
import { mintSessionJwt, walletUuid } from "@/lib/supabase/server";

// Regression (audit Findings 3, 6, 8; Phase 2 cross-side):
// - Finding 8: /api/stats/recompute must consume the `claims` table — a
//   market with a verified claim row can never hold tokens again, even
//   when its positions row was never marked claimed.
// - Finding 6 (wiring): the route must pass `direction` and `tokensMicro`
//   into VerifiedTrade so the ledger treats a sell's amount as outcome
//   tokens (not USDC stake) and a buy's tokens as expected_out_micro.
// - Finding 3: the wallet comes from the SIWS session, never the body.
// - Phase 2: cross-side swaps (yesToNo/noToYes) are rebalancing, not new
//   stake — they must be excluded from stats stake/accuracy/trade count
//   AND from the position rebuild, exactly as /api/trades/record excludes
//   them from positions.

process.env.SUPABASE_JWT_SECRET = "test-jwt-secret-for-recompute-tests";

const WALLET = Keypair.generate().publicKey.toBase58();
const OTHER = Keypair.generate().publicKey.toBase58();
const MARKET_ID = 267361431037972;

const fakeDb = vi.hoisted(() => ({
  tradeRows: [] as Record<string, unknown>[],
  marketRows: [] as Record<string, unknown>[],
  positionRows: [] as Record<string, unknown>[],
  claimRows: [] as Record<string, unknown>[],
  upsertedStats: [] as Record<string, unknown>[],
  upsertedPositions: [] as Record<string, unknown>[],
}));

vi.mock("@/lib/supabase/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/supabase/server")>();

  class FakeQuery {
    calls: string[] = [];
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
    order(col: string, opts?: { ascending?: boolean }) {
      this.calls.push(`order:${col}:${String(opts?.ascending)}`);
      return this;
    }
    upsert(values: Record<string, unknown>) {
      this.calls.push("upsert");
      this.upsertValues = values;
      if (this.table === "user_stats") fakeDb.upsertedStats.push(values);
      if (this.table === "positions") fakeDb.upsertedPositions.push(values);
      return this;
    }
    // Thenable: every list/upsert query in this route is awaited directly.
    then(resolve: (v: unknown) => void) {
      switch (this.table) {
        case "trades":
          resolve({ data: fakeDb.tradeRows, error: null });
          return;
        case "markets":
          resolve({ data: fakeDb.marketRows, error: null });
          return;
        case "positions":
          resolve({ data: fakeDb.positionRows, error: null });
          return;
        case "claims":
          resolve({ data: fakeDb.claimRows, error: null });
          return;
        default:
          resolve({ data: null, error: null });
      }
    }
    async maybeSingle() {
      return { data: null, error: null };
    }
  }

  const fakeClient = { from: (table: string) => new FakeQuery(table) };
  return { ...actual, getServiceClient: () => fakeClient };
});

vi.mock("@/lib/solana/connection", () => ({
  getConnection: () => ({}),
}));

vi.mock("@/lib/predict/client", () => ({
  getReadOnlyClient: () => ({
    marketPda: (id: number) => new PublicKey(Buffer.alloc(32, (id % 250) + 1)),
  }),
}));

vi.mock("@/lib/predict/pm-amm-helpers", () => ({
  fetchMarkets: async (_client: unknown, pdas: unknown[]) =>
    (pdas as unknown[]).map(() => ({ winningSide: 1, resolved: true })),
}));

// Imported AFTER the mocks so the route picks them up.
import { POST } from "@/app/api/stats/recompute/route";

function trade(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    market_id: MARKET_ID,
    side: "yes",
    direction: "usdcToYes",
    amount_micro: 5_000_000,
    expected_out_micro: 8_000_000,
    price_bps: 6250,
    created_at: "2026-12-02T00:00:00.000Z",
    ...over,
  };
}

function postRecompute(
  body: Record<string, unknown>,
  token: string | null = mintSessionJwt(WALLET),
): Promise<Response> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  const req = new NextRequest("http://localhost/api/stats/recompute", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  return POST(req);
}

describe("POST /api/stats/recompute", () => {
  beforeEach(() => {
    fakeDb.tradeRows = [];
    fakeDb.marketRows = [{ market_id: MARKET_ID, name: "Will BTC close above $100k?", category: "Crypto" }];
    fakeDb.positionRows = [];
    fakeDb.claimRows = [];
    fakeDb.upsertedStats = [];
    fakeDb.upsertedPositions = [];
  });

  it("derives the wallet from the session and ignores a different body wallet", async () => {
    const res = await postRecompute({ walletAddress: OTHER });
    expect(res.status).toBe(200);
    const payload = (await res.json()) as { walletAddress?: string };
    expect(payload.walletAddress).toBe(WALLET);
    expect(fakeDb.upsertedStats).toHaveLength(1);
    expect(fakeDb.upsertedStats[0].wallet_id).toBe(walletUuid(WALLET));
    expect(fakeDb.upsertedStats[0].wallet_address).toBe(WALLET);
  });

  it("requires a SIWS session (401 without a token)", async () => {
    const res = await postRecompute({ walletAddress: WALLET }, null);
    expect(res.status).toBe(401);
    expect(fakeDb.upsertedStats).toHaveLength(0);
  });

  it("passes sell direction to the ledger: a sell realises proceeds minus cost basis, not token units", async () => {
    // Buy 5 mUSDC -> 8m YES tokens, then sell 4m tokens for 3 mUSDC.
    // Market resolved YES. Ledger: sell P&L = 3m - 2.5m cost = +0.5m;
    // remaining 4m tokens resolve YES: +4m - 2.5m cost = +1.5m.
    // Total realised +2m on 5m staked. (Without the direction wiring the
    // sell's 4m tokens would be misread as 4m USDC of extra stake.)
    fakeDb.tradeRows = [
      trade(),
      trade({
        direction: "yesToUsdc",
        amount_micro: 4_000_000,
        expected_out_micro: 3_000_000,
        price_bps: 7500,
        created_at: "2026-12-02T00:01:00.000Z",
      }),
    ];

    const res = await postRecompute({ walletAddress: WALLET });
    expect(res.status).toBe(200);
    expect(fakeDb.upsertedStats).toHaveLength(1);
    expect(fakeDb.upsertedStats[0].realized_pnl_micro).toBe(2_000_000);
    expect(fakeDb.upsertedStats[0].total_staked_micro).toBe(5_000_000);
    expect(fakeDb.upsertedStats[0].trades_count).toBe(2);

    expect(fakeDb.upsertedPositions).toHaveLength(1);
    const pos = fakeDb.upsertedPositions[0];
    expect(pos.yes_balance_micro).toBe(4_000_000);
    expect(pos.cost_basis_micro).toBe(2_500_000);
    expect(pos.realized_pnl_micro).toBe(500_000);
    expect(pos.claimed).toBe(false);
  });

  it("excludes a cross-side swap from stats stake/accuracy and from positions", async () => {
    // Buy 5 mUSDC -> 8m YES tokens, then swap 4m YES -> 3m NO tokens.
    // The swap is rebalancing, not a new prediction: it must not add its
    // 4m input tokens as stake, must not count as a second trade, and
    // must leave the YES position exactly as the buy left it (record
    // touches no position for cross-side swaps, and neither may this
    // rebuild). Market resolved YES (mocked fetchMarkets).
    // Without the exclusion the swap would read as a 4m "buy": stake 9m,
    // realised +2m, trades 2.
    fakeDb.tradeRows = [
      trade(),
      trade({
        direction: "yesToNo",
        amount_micro: 4_000_000,
        expected_out_micro: 3_000_000,
        price_bps: null,
        created_at: "2026-12-02T00:01:00.000Z",
      }),
    ];

    const res = await postRecompute({ walletAddress: WALLET });
    expect(res.status).toBe(200);
    expect(fakeDb.upsertedStats).toHaveLength(1);
    const stats = fakeDb.upsertedStats[0];
    expect(stats.total_staked_micro).toBe(5_000_000);
    // 8m winning tokens - 5m cost.
    expect(stats.realized_pnl_micro).toBe(3_000_000);
    expect(stats.trades_count).toBe(1);
    expect(stats.resolved_count).toBe(1);
    expect(stats.correct_count).toBe(1);

    expect(fakeDb.upsertedPositions).toHaveLength(1);
    const pos = fakeDb.upsertedPositions[0];
    expect(pos.side).toBe("yes");
    expect(pos.yes_balance_micro).toBe(8_000_000);
    expect(pos.cost_basis_micro).toBe(5_000_000);
  });

  it("a cross-side-only wallet has no stake, no prediction and no position", async () => {
    // No buy ever happened on this market — only a yesToNo rebalance.
    // Nothing was deployed, nothing was predicted, no position exists.
    fakeDb.tradeRows = [
      trade({
        direction: "yesToNo",
        amount_micro: 4_000_000,
        expected_out_micro: 3_000_000,
        price_bps: null,
      }),
    ];

    const res = await postRecompute({ walletAddress: WALLET });
    expect(res.status).toBe(200);
    expect(fakeDb.upsertedStats).toHaveLength(1);
    const stats = fakeDb.upsertedStats[0];
    expect(stats.total_staked_micro).toBe(0);
    expect(stats.realized_pnl_micro).toBe(0);
    expect(stats.trades_count).toBe(0);
    expect(stats.resolved_count).toBe(0);
    expect(stats.correct_count).toBe(0);
    expect(stats.roi_bps).toBeNull();
    expect(fakeDb.upsertedPositions).toHaveLength(0);
  });

  it("a claims-table row settles the position even when the positions row was never marked claimed", async () => {
    fakeDb.tradeRows = [trade()];
    fakeDb.claimRows = [{ market_id: MARKET_ID, payout_micro: 8_000_000 }];
    // The positions row still shows the pre-claim balance, unclaimed —
    // exactly the gap the positions-only fix cannot close.
    fakeDb.positionRows = [
      {
        id: "pos-1",
        wallet_id: walletUuid(WALLET),
        market_id: MARKET_ID,
        side: "yes",
        yes_balance_micro: 8_000_000,
        no_balance_micro: 0,
        cost_basis_micro: 5_000_000,
        realized_pnl_micro: 0,
        claimed: false,
      },
    ];

    const res = await postRecompute({ walletAddress: WALLET });
    expect(res.status).toBe(200);
    expect(fakeDb.upsertedPositions).toHaveLength(1);
    const pos = fakeDb.upsertedPositions[0];
    expect(pos.yes_balance_micro).toBe(0);
    expect(pos.no_balance_micro).toBe(0);
    expect(pos.cost_basis_micro).toBe(0);
    // Realised = claim payout (8m) - rebuilt cost basis (5m).
    expect(pos.realized_pnl_micro).toBe(3_000_000);
    expect(pos.claimed).toBe(true);
  });

  it("a row already marked claimed keeps its recorded realised P&L", async () => {
    fakeDb.tradeRows = [trade()];
    fakeDb.claimRows = [{ market_id: MARKET_ID, payout_micro: 8_000_000 }];
    fakeDb.positionRows = [
      {
        id: "pos-1",
        wallet_id: walletUuid(WALLET),
        market_id: MARKET_ID,
        side: "yes",
        yes_balance_micro: 0,
        no_balance_micro: 0,
        cost_basis_micro: 0,
        realized_pnl_micro: 3_000_000,
        claimed: true,
      },
    ];

    const res = await postRecompute({ walletAddress: WALLET });
    expect(res.status).toBe(200);
    expect(fakeDb.upsertedPositions).toHaveLength(1);
    const pos = fakeDb.upsertedPositions[0];
    expect(pos.yes_balance_micro).toBe(0);
    expect(pos.cost_basis_micro).toBe(0);
    expect(pos.realized_pnl_micro).toBe(3_000_000);
    expect(pos.claimed).toBe(true);
  });
});
