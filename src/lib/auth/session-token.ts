/**
 * Client-safe helpers for the SIWS session JWT.
 *
 * The JWT minted by /api/auth/verify (HS256, SUPABASE_JWT_SECRET) is the
 * credential API routes accept (they verify it themselves — see
 * verifySessionJwt in lib/auth/session.ts). The browser deliberately holds
 * NO Supabase Auth session: GoTrue looks the JWT's `sub` up in auth.users,
 * and wallet-derived UUIDs have no row there, so setSession() throws
 * "User from sub claim in JWT does not exist". Authenticated here therefore
 * means "a stored SIWS JWT exists for this wallet and has not expired".
 * Never put a secret in this file — it only decodes the payload.
 */

function decodePayload(token: string): Record<string, unknown> | null {
  try {
    const payload = token.split(".")[1];
    if (!payload) return null;
    const json = atob(payload.replace(/-/g, "+").replace(/_/g, "/"));
    const parsed: unknown = JSON.parse(json);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Expiry (unix seconds) from a SIWS JWT payload, or null when unreadable. */
export function getSessionTokenExpiry(token: string): number | null {
  const payload = decodePayload(token);
  return payload && typeof payload.exp === "number" ? payload.exp : null;
}

/** True when the token parses and its exp is still in the future. */
export function isSessionTokenFresh(
  token: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): boolean {
  const exp = getSessionTokenExpiry(token);
  return exp !== null && exp > nowSeconds;
}
