import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { Keypair } from "@solana/web3.js";
import { mintSessionJwt } from "@/lib/supabase/server";

// Regression (audit Findings 3, 8):
// - Finding 8: /api/claims/record must persist every verified claim to
//   the `claims` table (unique signature) so a later recompute can never
//   resurrect the claimed tokens. Re-recording the same signature returns
//   created: false and writes nothing twice.
// - Finding 3: a SIWS session for the claiming wallet is required.
// - Finding 7 (kept): a zero-payout losing-only claim still settles and
//   still writes its claims row.

process.env.SUPABASE_JWT_SECRET = "test-jwt-secret-for-claims-record-tests";

const WALLET = Keypair.generate().publicKey.toBase58();
const OTHER = Keypair.generate().publicKey.toBase58();
const MARKET_ID = 267361431037972;

const fakeDb = vi.hoisted(() => ({
  claimRow: null as Record<string, unknown> | null,
  positionRows: [] as Record<string, unknown>[],
  insertedClaims: [] as Record<string, unknown>[],
  updatedPositions: [] as { id: string; fields: Record<string, unknown> }[],
  insertClaimError: null as { code: string; message: string } | null,
}));

vi.mock("@/lib/supabase/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/supabase/server")>();

  class FakeQuery {
    calls: string[] = [];
    private insertValues: Record<string, unknown> | null = null;
    private updateValues: Record<string, unknown> | null = null;
    private updateId: string | null = null;
    constructor(private readonly table: string) {}
    select(cols: string) {
      this.calls.push(`select:${cols}`);
      return this;
    }
    eq(col: string, value: unknown) {
      this.calls.push(`eq:${col}:${JSON.stringify(value)}`);
      if (col === "id" && typeof value === "string") this.updateId = value;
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
    then(resolve: (v: unknown) => void) {
      if (this.table === "positions" && this.calls.some((c) => c.startsWith("update:"))) {
        if (this.updateValues && this.updateId) {
          fakeDb.updatedPositions.push({ id: this.updateId, fields: this.updateValues });
        }
        resolve({ data: null, error: null });
        return;
      }
      if (this.table === "positions") {
        resolve({ data: fakeDb.positionRows, error: null });
        return;
      }
      resolve({ data: null, error: null });
    }
    async single() {
      if (this.table === "claims" && this.insertValues) {
        if (fakeDb.insertClaimError) {
          return { data: null, error: fakeDb.insertClaimError };
        }
        const row = { id: "claim-1", ...this.insertValues };
        fakeDb.insertedClaims.push(row);
        return { data: row, error: null };
      }
      return { data: null, error: null };
    }
    async maybeSingle() {
      if (this.table === "claims") {
        return { data: fakeDb.claimRow, error: null };
      }
      return { data: null, error: null };
    }
  }

  const fakeClient = { from: (table: string) => new FakeQuery(table) };
  return { ...actual, getServiceClient: () => fakeClient };
});

vi.mock("@/lib/predict/verify", () => ({
  verifyTransaction: vi.fn(async () => ({ ok: true, slot: 55 })),
}));

vi.mock("@/lib/solana/connection", () => ({
  getConnection: () => ({}),
}));

vi.mock("@/lib/predict/client", () => ({
  getReadOnlyClient: () => ({
    marketPda: (id: number) => `pda-${id}`,
    fetchMarket: async () => ({ winningSide: 1 }),
  }),
}));

// Imported AFTER the mocks so the route picks them up.
import { POST } from "@/app/api/claims/record/route";

function winningRow(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "pos-1",
    side: "yes",
    yes_balance_micro: 8_000_000,
    no_balance_micro: 0,
    cost_basis_micro: 5_000_000,
    realized_pnl_micro: 0,
    claimed: false,
    ...over,
  };
}

function postClaim(
  body: Record<string, unknown>,
  token: string | null = mintSessionJwt(WALLET),
): Promise<Response> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  const req = new NextRequest("http://localhost/api/claims/record", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  return POST(req);
}

const BODY = {
  signature: "sig-claim-1",
  walletAddress: WALLET,
  marketId: MARKET_ID,
  side: "yes",
};

describe("POST /api/claims/record — Finding 8 claims table", () => {
  beforeEach(() => {
    fakeDb.claimRow = null;
    fakeDb.positionRows = [winningRow()];
    fakeDb.insertedClaims = [];
    fakeDb.updatedPositions = [];
    fakeDb.insertClaimError = null;
  });

  it("writes a claims row and settles the position", async () => {
    const res = await postClaim(BODY);
    expect(res.status).toBe(201);
    const payload = (await res.json()) as { claimedMicro?: number; created?: boolean };
    expect(payload.claimedMicro).toBe(8_000_000);
    expect(payload.created).toBe(true);

    expect(fakeDb.insertedClaims).toHaveLength(1);
    const claim = fakeDb.insertedClaims[0];
    expect(claim.signature).toBe("sig-claim-1");
    expect(claim.market_id).toBe(MARKET_ID);
    expect(claim.payout_micro).toBe(8_000_000);
    expect(claim.slot).toBe(55);

    expect(fakeDb.updatedPositions).toHaveLength(1);
    const update = fakeDb.updatedPositions[0];
    expect(update.id).toBe("pos-1");
    expect(update.fields.claimed).toBe(true);
    expect(update.fields.yes_balance_micro).toBe(0);
    expect(update.fields.cost_basis_micro).toBe(0);
    expect(update.fields.realized_pnl_micro).toBe(3_000_000);
  });

  it("returns created:false and writes nothing twice for the same signature", async () => {
    fakeDb.claimRow = {
      id: "claim-1",
      signature: "sig-claim-1",
      payout_micro: 8_000_000,
    };

    const res = await postClaim(BODY);
    expect(res.status).toBe(200);
    const payload = (await res.json()) as { claimedMicro?: number; created?: boolean };
    expect(payload.claimedMicro).toBe(8_000_000);
    expect(payload.created).toBe(false);
    expect(fakeDb.insertedClaims).toHaveLength(0);
    expect(fakeDb.updatedPositions).toHaveLength(0);
  });

  it("a concurrent duplicate insert (23505) is treated as already claimed", async () => {
    fakeDb.insertClaimError = { code: "23505", message: "duplicate key" };

    const res = await postClaim(BODY);
    expect(res.status).toBe(200);
    const payload = (await res.json()) as { created?: boolean };
    expect(payload.created).toBe(false);
    // The positions were NOT settled by this request — the winning
    // request owns the settlement.
    expect(fakeDb.updatedPositions).toHaveLength(0);
  });

  it("a zero-payout losing-only claim still writes its claims row", async () => {
    fakeDb.positionRows = [
      winningRow({
        id: "pos-lose",
        side: "no",
        yes_balance_micro: 0,
        no_balance_micro: 2_000_000,
        cost_basis_micro: 1_500_000,
      }),
    ];

    const res = await postClaim({ ...BODY, side: "no" });
    expect(res.status).toBe(201);
    const payload = (await res.json()) as { claimedMicro?: number };
    expect(payload.claimedMicro).toBe(0);
    expect(fakeDb.insertedClaims).toHaveLength(1);
    expect(fakeDb.insertedClaims[0].payout_micro).toBe(0);
    expect(fakeDb.updatedPositions).toHaveLength(1);
    expect(fakeDb.updatedPositions[0].fields.claimed).toBe(true);
    expect(fakeDb.updatedPositions[0].fields.realized_pnl_micro).toBe(-1_500_000);
  });
});

describe("POST /api/claims/record — Finding 3 auth", () => {
  beforeEach(() => {
    fakeDb.claimRow = null;
    fakeDb.positionRows = [winningRow()];
    fakeDb.insertedClaims = [];
    fakeDb.updatedPositions = [];
    fakeDb.insertClaimError = null;
  });

  it("requires a SIWS session (401 without a token)", async () => {
    const res = await postClaim(BODY, null);
    expect(res.status).toBe(401);
    expect(fakeDb.insertedClaims).toHaveLength(0);
  });

  it("rejects a session for a different wallet (403)", async () => {
    const res = await postClaim(BODY, mintSessionJwt(OTHER));
    expect(res.status).toBe(403);
    expect(fakeDb.insertedClaims).toHaveLength(0);
  });
});
