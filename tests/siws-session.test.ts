import { describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { mintSessionJwt, walletUuid } from "@/lib/supabase/server";
import { verifySessionJwt } from "@/lib/auth/session";
import { getSessionTokenExpiry, isSessionTokenFresh } from "@/lib/auth/session-token";

// Regression: the SIWS session must verify server-side without any
// Supabase Auth user row. GoTrue's setSession() rejects the minted JWT
// ("User from sub claim in JWT does not exist") because wallet-derived
// UUIDs have no auth.users row — so API routes verify the JWT themselves
// (verifySessionJwt) and the browser holds no Supabase Auth session.
process.env.SUPABASE_JWT_SECRET = "test-jwt-secret-for-siws-session-tests";

const WALLET = "FqbhAP1wSPRRtCpwrHYqcfGTkYdwUTt7kb2xytTNeGcZ";

function base64url(input: Buffer | string): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/** Hand-craft a token with the same shape as mintSessionJwt, custom expiry. */
function craftToken(walletAddress: string, exp: number): string {
  const header = base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64url(
    JSON.stringify({
      sub: walletUuid(walletAddress),
      wallet_address: walletAddress,
      role: "authenticated",
      aud: "authenticated",
      iat: Math.floor(Date.now() / 1000),
      exp,
    }),
  );
  const sig = base64url(
    createHmac("sha256", process.env.SUPABASE_JWT_SECRET as string)
      .update(`${header}.${payload}`)
      .digest(),
  );
  return `${header}.${payload}.${sig}`;
}

/**
 * Hand-craft a token from arbitrary header/payload objects, signed with the
 * test secret — for the strictness cases (missing exp, wrong aud, wrong
 * alg). `signature` defaults to a correct HMAC over header.payload; pass
 * "" for an alg:none-style empty signature.
 */
function craftRaw(
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
  signature?: string,
): string {
  const h = base64url(JSON.stringify(header));
  const p = base64url(JSON.stringify(payload));
  const sig =
    signature ??
    base64url(
      createHmac("sha256", process.env.SUPABASE_JWT_SECRET as string)
        .update(`${h}.${p}`)
        .digest(),
    );
  return `${h}.${p}.${sig}`;
}

function validPayload(over: Record<string, unknown> = {}): Record<string, unknown> {
  const now = Math.floor(Date.now() / 1000);
  return {
    sub: walletUuid(WALLET),
    wallet_address: WALLET,
    role: "authenticated",
    aud: "authenticated",
    iat: now,
    exp: now + 3600,
    ...over,
  };
}

describe("mintSessionJwt / verifySessionJwt round-trip", () => {
  it("verifies the minted token and returns the wallet + walletId", () => {
    const token = mintSessionJwt(WALLET);
    const session = verifySessionJwt(token);
    expect(session).not.toBeNull();
    expect(session?.walletAddress).toBe(WALLET);
    expect(session?.walletId).toBe(walletUuid(WALLET));
  });

  it("rejects a token with a tampered signature", () => {
    const token = mintSessionJwt(WALLET);
    const parts = token.split(".");
    const tampered = `${parts[0]}.${parts[1]}.${base64url(Buffer.from("0".repeat(32)))}`;
    expect(verifySessionJwt(tampered)).toBeNull();
  });

  it("rejects a token minted under a different secret", () => {
    const good = process.env.SUPABASE_JWT_SECRET;
    process.env.SUPABASE_JWT_SECRET = "a-different-secret";
    const foreign = mintSessionJwt(WALLET);
    process.env.SUPABASE_JWT_SECRET = good;
    expect(verifySessionJwt(foreign)).toBeNull();
  });

  it("rejects an expired token", () => {
    const expired = craftToken(WALLET, Math.floor(Date.now() / 1000) - 60);
    expect(verifySessionJwt(expired)).toBeNull();
  });

  // Hardening (Phase 1 Workstream A, §3.3): exp is REQUIRED, aud must
  // match, and the header alg must be HS256. A correctly-signed token
  // missing any of these used to be accepted.
  it("rejects a correctly-signed token with no exp (it would never expire)", () => {
    const { exp: _exp, ...payload } = validPayload();
    const token = craftRaw({ alg: "HS256", typ: "JWT" }, payload);
    expect(verifySessionJwt(token)).toBeNull();
  });

  it("rejects a token with a non-numeric exp", () => {
    const token = craftRaw(
      { alg: "HS256", typ: "JWT" },
      validPayload({ exp: "tomorrow" }),
    );
    expect(verifySessionJwt(token)).toBeNull();
  });

  it("rejects a token with the wrong aud", () => {
    const token = craftRaw(
      { alg: "HS256", typ: "JWT" },
      validPayload({ aud: "someone-else" }),
    );
    expect(verifySessionJwt(token)).toBeNull();
  });

  it("rejects a token with no aud", () => {
    const { aud: _aud, ...payload } = validPayload();
    const token = craftRaw({ alg: "HS256", typ: "JWT" }, payload);
    expect(verifySessionJwt(token)).toBeNull();
  });

  it("rejects an alg:none token, even with an empty signature", () => {
    const token = craftRaw({ alg: "none", typ: "JWT" }, validPayload(), "");
    expect(verifySessionJwt(token)).toBeNull();
  });

  it("rejects a token whose header claims a different alg (HS384)", () => {
    // Signed correctly under the test secret — the header itself is the
    // lie, and the verifier must not trust it.
    const token = craftRaw({ alg: "HS384", typ: "JWT" }, validPayload());
    expect(verifySessionJwt(token)).toBeNull();
  });

  it("rejects a token with a non-JSON header", () => {
    const payload = base64url(JSON.stringify(validPayload()));
    const sig = base64url(
      createHmac("sha256", process.env.SUPABASE_JWT_SECRET as string)
        .update(`${base64url("not json")}.${payload}`)
        .digest(),
    );
    expect(verifySessionJwt(`${base64url("not json")}.${payload}.${sig}`)).toBeNull();
  });

  it("rejects garbage and empty tokens", () => {
    expect(verifySessionJwt(null)).toBeNull();
    expect(verifySessionJwt("")).toBeNull();
    expect(verifySessionJwt("not.a.token")).toBeNull();
  });
});

describe("isSessionTokenFresh (client-side expiry check)", () => {
  it("reports a freshly minted token as fresh with a ~24h expiry", () => {
    const token = mintSessionJwt(WALLET);
    expect(isSessionTokenFresh(token)).toBe(true);
    const exp = getSessionTokenExpiry(token);
    expect(exp).not.toBeNull();
    const hoursLeft = ((exp as number) - Math.floor(Date.now() / 1000)) / 3600;
    expect(hoursLeft).toBeGreaterThan(23);
    expect(hoursLeft).toBeLessThanOrEqual(24);
  });

  it("reports an expired token as stale", () => {
    const expired = craftToken(WALLET, Math.floor(Date.now() / 1000) - 60);
    expect(isSessionTokenFresh(expired)).toBe(false);
  });

  it("reports garbage as stale with a null expiry", () => {
    expect(isSessionTokenFresh("garbage")).toBe(false);
    expect(getSessionTokenExpiry("garbage")).toBeNull();
  });
});

// Regression: Phantom mobile rejects signMessage payloads it cannot display —
// a non-ASCII character in the SIWS statement (the em-dash) made every
// sign-in fail with "The app's signature request cannot be shown due to
// invalid formatting." The signed message must stay pure ASCII.
describe("SIWS message is wallet-safe ASCII", () => {
  it("contains no non-ASCII characters", async () => {
    const { siwsMessage, SIWS_STATEMENT } = await import("@/lib/auth/siws");
    expect(SIWS_STATEMENT).toMatch(/^[\x00-\x7F]*$/);
    const msg = siwsMessage(WALLET, "test-nonce-123");
    expect(msg).toMatch(/^[\x00-\x7F]*$/);
  });

  it("still verifies a signature over the ASCII message", async () => {
    const { siwsMessage, verifySiwsSignature } = await import("@/lib/auth/siws");
    const nacl = (await import("tweetnacl")).default;
    const kp = nacl.sign.keyPair();
    const address = new (await import("@solana/web3.js")).PublicKey(kp.publicKey).toBase58();
    const nonce = "ascii-nonce-456";
    const message = new TextEncoder().encode(siwsMessage(address, nonce));
    const sig = nacl.sign.detached(message, kp.secretKey);
    expect(
      verifySiwsSignature(address, nonce, Buffer.from(sig).toString("base64")),
    ).toBe(true);
  });
});

// Regression: Phantom refuses to show a signature request when the domain in
// the sign-in message does not match the requesting app's origin. The bare
// name "mirrormarkets" failed on the Copy page 2026-12-04 ("the domain in
// the sign-in message does not match the requesting app's origin"), blocking
// SIWS sign-in entirely — the domain must be the production origin host.
describe("SIWS domain matches the production origin", () => {
  it("is mirrormarkets.vercel.app and opens the message", async () => {
    const { SIWS_DOMAIN, siwsMessage } = await import("@/lib/auth/siws");
    expect(SIWS_DOMAIN).toBe("mirrormarkets.vercel.app");
    const msg = siwsMessage(WALLET, "test-nonce-123");
    expect(msg.startsWith("mirrormarkets.vercel.app wants you to sign in with your Solana account:")).toBe(
      true,
    );
  });
});
