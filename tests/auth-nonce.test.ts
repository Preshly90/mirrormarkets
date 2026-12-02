import { beforeEach, describe, expect, it, vi } from "vitest";
import nacl from "tweetnacl";
import { NextRequest } from "next/server";
import { PublicKey } from "@solana/web3.js";
import { siwsMessage } from "@/lib/auth/siws";

// Regression (audit Finding 9, Medium): nonce consumption must be atomic.
// The old code read the nonce, then updated it by id with no used=false
// predicate, so two concurrent verifies of the same nonce could both
// succeed. The route now consumes with a single UPDATE matching
// id AND used=false AND expires_at > now(), and mints the JWT only when
// exactly one row comes back.

process.env.SUPABASE_JWT_SECRET = "test-jwt-secret-for-auth-nonce-tests";

type NonceRow = {
  id: string;
  wallet_address: string;
  nonce: string;
  expires_at: string;
  used: boolean;
  created_at: string;
};

const fakeDb = vi.hoisted(() => ({
  nonceRow: null as NonceRow | null,
  nonceError: null as { message: string } | null,
  // null = the consume UPDATE matched zero rows (already used / expired).
  consumeRow: null as { id: string } | null,
  consumeError: null as { message: string } | null,
  queries: [] as { table: string; calls: string[] }[],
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
    gt(col: string, value: unknown) {
      this.calls.push(`gt:${col}:${String(value)}`);
      return this;
    }
    update(values: Record<string, unknown>) {
      this.calls.push(`update:${JSON.stringify(values)}`);
      return this;
    }
    async upsert() {
      fakeDb.queries.push({ table: this.table, calls: [...this.calls, "upsert"] });
      return { error: null };
    }
    async maybeSingle() {
      fakeDb.queries.push({ table: this.table, calls: [...this.calls] });
      const isConsume = this.calls.some((c) => c.startsWith("update:"));
      if (isConsume) return { data: fakeDb.consumeRow, error: fakeDb.consumeError };
      return { data: fakeDb.nonceRow, error: fakeDb.nonceError };
    }
  }

  const fakeClient = {
    from: (table: string) => new FakeQuery(table),
  };
  return { ...actual, getServiceClient: () => fakeClient };
});

// Imported AFTER the mock so the route picks up the fake service client.
import { POST } from "@/app/api/auth/verify/route";

const keypair = nacl.sign.keyPair();
const WALLET = new PublicKey(keypair.publicKey).toBase58();
const NONCE = "test-nonce-123";
const NONCE_ID = "00000000-0000-0000-0000-000000000001";

function freshNonceRow(over: Partial<NonceRow> = {}): NonceRow {
  return {
    id: NONCE_ID,
    wallet_address: WALLET,
    nonce: NONCE,
    expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
    used: false,
    created_at: new Date().toISOString(),
    ...over,
  };
}

function signNonce(): string {
  const message = new TextEncoder().encode(siwsMessage(WALLET, NONCE));
  return Buffer.from(nacl.sign.detached(message, keypair.secretKey)).toString("base64");
}

function postVerify(body: Record<string, unknown>): Promise<Response> {
  const req = new NextRequest("http://localhost/api/auth/verify", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return POST(req);
}

function consumeQuery() {
  return fakeDb.queries.find((q) =>
    q.table === "auth_nonces" && q.calls.some((c) => c.startsWith("update:")),
  );
}

describe("POST /api/auth/verify — atomic nonce consumption", () => {
  beforeEach(() => {
    fakeDb.nonceRow = freshNonceRow();
    fakeDb.nonceError = null;
    fakeDb.consumeRow = { id: NONCE_ID };
    fakeDb.consumeError = null;
    fakeDb.queries = [];
  });

  it("mints a JWT and consumes the nonce with id + used=false + expires_at predicates", async () => {
    const res = await postVerify({
      walletAddress: WALLET,
      nonce: NONCE,
      signature: signNonce(),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { token?: string; walletAddress?: string };
    expect(body.token).toBeTruthy();
    expect(body.walletAddress).toBe(WALLET);

    const consume = consumeQuery();
    expect(consume).toBeDefined();
    expect(consume?.calls).toContain(`eq:id:${JSON.stringify(NONCE_ID)}`);
    expect(consume?.calls).toContain("eq:used:false");
    const gt = consume?.calls.find((c) => c.startsWith("gt:expires_at:"));
    expect(gt).toBeDefined();
    // The expiry bound is "now" — within a few seconds of the test run.
    const bound = Date.parse(gt!.slice("gt:expires_at:".length));
    expect(Math.abs(bound - Date.now())).toBeLessThan(10_000);
    expect(consume?.calls).toContain("select:id");
  });

  it("rejects when the consume UPDATE matches zero rows (concurrent replay)", async () => {
    // The nonce still reads as unused, but a concurrent request already
    // consumed it: the atomic UPDATE matches nothing.
    fakeDb.consumeRow = null;

    const res = await postVerify({
      walletAddress: WALLET,
      nonce: NONCE,
      signature: signNonce(),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string; token?: string };
    expect(body.error).toBe("Nonce not found or already used.");
    expect(body.token).toBeUndefined();
  });

  it("rejects an already-expired nonce before verifying the signature", async () => {
    fakeDb.nonceRow = freshNonceRow({
      expires_at: new Date(Date.now() - 60_000).toISOString(),
    });

    const res = await postVerify({
      walletAddress: WALLET,
      nonce: NONCE,
      signature: signNonce(),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toBe("Nonce has expired. Request a fresh one.");
    expect(consumeQuery()).toBeUndefined();
  });

  it("never consumes the nonce when the signature does not verify", async () => {
    const res = await postVerify({
      walletAddress: WALLET,
      nonce: NONCE,
      signature: Buffer.from("not a real signature").toString("base64"),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toBe("Signature does not verify for this wallet and nonce.");
    expect(consumeQuery()).toBeUndefined();
  });
});
