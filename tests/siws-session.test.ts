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
