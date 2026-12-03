import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { Connection, PublicKey } from "@solana/web3.js";
import { fundBurner, type FundResult } from "@/lib/predict/burner";
import {
  claimUiReducer,
  formatClaimFailure,
  formatRetryAfter,
  runExternalClaim,
  type ClaimUiState,
} from "@/lib/wallet/external-claim";

// Manual "Claim mUSDC" for connected external wallets: the button's state
// machine, the faucet's retry delay rendered as minutes, the double-claim
// guard (the faucet must never be hit twice by one tap), and the hard rule
// that nothing auto-claims — the provider method is only ever invoked from
// the WalletBar tap handler. No live faucet is hit here: fetch is mocked
// and fundBurner is exercised through it.

const OWNER = new PublicKey("11111111111111111111111111111111");

function fakeConnection(): Connection {
  return {
    confirmTransaction: vi.fn().mockResolvedValue({}),
  } as unknown as Connection;
}

function mockFetchOnce(body: unknown, ok: boolean, retryAfter?: string) {
  const fetchMock = vi.fn().mockResolvedValue({
    ok,
    status: ok ? 200 : 429,
    headers: { get: (name: string) => (name === "Retry-After" ? (retryAfter ?? null) : null) },
    json: async () => body,
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("claimUiReducer — idle → claiming → success / failure", () => {
  const idle: ClaimUiState = { phase: "idle" };

  it("starts from idle", () => {
    expect(claimUiReducer(idle, { type: "start" })).toEqual({ phase: "claiming" });
  });

  it("ignores a second start while claiming (double-tap guard in the UI)", () => {
    const claiming = claimUiReducer(idle, { type: "start" });
    expect(claimUiReducer(claiming, { type: "start" })).toBe(claiming);
  });

  it("resolves claiming to success with the faucet signature", () => {
    const claiming = claimUiReducer(idle, { type: "start" });
    expect(claimUiReducer(claiming, { type: "success", signature: "sig123" })).toEqual({
      phase: "success",
      signature: "sig123",
    });
  });

  it("resolves claiming to failure carrying the reason and retry delay", () => {
    const claiming = claimUiReducer(idle, { type: "start" });
    expect(
      claimUiReducer(claiming, {
        type: "failure",
        reason: "1 claim per wallet per hour",
        retryAfterSecs: 3600,
      }),
    ).toEqual({
      phase: "failure",
      reason: "1 claim per wallet per hour",
      retryAfterSecs: 3600,
    });
  });

  it("ignores a success or failure that arrives with no claim in flight", () => {
    expect(claimUiReducer(idle, { type: "success", signature: "sig123" })).toBe(idle);
    expect(claimUiReducer(idle, { type: "failure", reason: "nope" })).toBe(idle);
  });

  it("resets to idle from any phase", () => {
    const success = claimUiReducer(claimUiReducer(idle, { type: "start" }), {
      type: "success",
      signature: "sig123",
    });
    expect(claimUiReducer(success, { type: "reset" })).toEqual({ phase: "idle" });
    expect(claimUiReducer(idle, { type: "reset" })).toEqual({ phase: "idle" });
  });

  it("can claim again after a failure", () => {
    const failed = claimUiReducer(claimUiReducer(idle, { type: "start" }), {
      type: "failure",
      reason: "faucet unreachable",
    });
    expect(claimUiReducer(failed, { type: "start" })).toEqual({ phase: "claiming" });
  });
});

describe("formatRetryAfter — faucet delay rendered as minutes", () => {
  it("renders a full hour as ~60 min", () => {
    expect(formatRetryAfter(3600)).toBe("try again in ~60 min");
  });

  it("rounds partial minutes up (90s → ~2 min)", () => {
    expect(formatRetryAfter(90)).toBe("try again in ~2 min");
  });

  it("never renders 0 min", () => {
    expect(formatRetryAfter(30)).toBe("try again in ~1 min");
  });

  it("returns null when there is no delay", () => {
    expect(formatRetryAfter(undefined)).toBeNull();
    expect(formatRetryAfter(0)).toBeNull();
  });

  it("formatClaimFailure appends the minutes to the faucet's own reason", () => {
    expect(formatClaimFailure("1 claim per wallet per hour", 3600)).toBe(
      "1 claim per wallet per hour — try again in ~60 min.",
    );
    expect(formatClaimFailure("faucet unreachable (boom)")).toBe("faucet unreachable (boom)");
  });
});

describe("runExternalClaim — manual only, guarded, refreshes on success", () => {
  it("refuses a burner wallet and never calls the faucet", async () => {
    const claim = vi.fn();
    const refresh = vi.fn();
    const result = await runExternalClaim({
      isExternal: false,
      publicKey: OWNER,
      connection: fakeConnection(),
      claim,
      refreshBalances: refresh,
      inFlight: { current: false },
    });
    expect(result.funded).toBe(false);
    if (!result.funded) expect(result.reason).toContain("connected wallet");
    expect(claim).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("on success refreshes balances from chain before resolving", async () => {
    const claim = vi.fn().mockResolvedValue({ funded: true, signature: "sig1", usdc: 1000, sol: 0 });
    const refresh = vi.fn().mockResolvedValue(undefined);
    const inFlight = { current: false };
    const result = await runExternalClaim({
      isExternal: true,
      publicKey: OWNER,
      connection: fakeConnection(),
      claim,
      refreshBalances: refresh,
      inFlight,
    });
    expect(result).toEqual({ funded: true, signature: "sig1", usdc: 1000, sol: 0 });
    expect(claim).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(inFlight.current).toBe(false);
  });

  it("does not refresh balances when the faucet refuses", async () => {
    const refused: FundResult = {
      funded: false,
      reason: "1 claim per wallet per hour",
      retryAfterSecs: 3600,
    };
    const claim = vi.fn().mockResolvedValue(refused);
    const refresh = vi.fn();
    const result = await runExternalClaim({
      isExternal: true,
      publicKey: OWNER,
      connection: fakeConnection(),
      claim,
      refreshBalances: refresh,
      inFlight: { current: false },
    });
    expect(result).toEqual(refused);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("second call while one is in flight is refused and the faucet is hit once", async () => {
    let resolveClaim!: (r: FundResult) => void;
    let calls = 0;
    const claim = vi.fn().mockImplementation(() => {
      calls += 1;
      // First call stays in flight until the test resolves it; later calls
      // succeed immediately so the "claim again afterwards" check can run.
      return calls === 1
        ? new Promise<FundResult>((resolve) => {
            resolveClaim = resolve;
          })
        : Promise.resolve({ funded: true, signature: "sig3", usdc: 1000, sol: 0 });
    });
    const inFlight = { current: false };
    const deps = {
      isExternal: true,
      publicKey: OWNER,
      connection: fakeConnection(),
      claim,
      refreshBalances: vi.fn().mockResolvedValue(undefined),
      inFlight,
    };
    const first = runExternalClaim(deps);
    const second = runExternalClaim(deps);
    const secondResult = await second;
    expect(secondResult.funded).toBe(false);
    if (!secondResult.funded) {
      expect(secondResult.reason).toContain("already in progress");
    }
    expect(claim).toHaveBeenCalledTimes(1);
    resolveClaim({ funded: true, signature: "sig2", usdc: 1000, sol: 0 });
    expect(await first).toEqual({ funded: true, signature: "sig2", usdc: 1000, sol: 0 });
    expect(inFlight.current).toBe(false);
    // A later claim works again once the first finishes.
    const third = await runExternalClaim(deps);
    expect(third).toEqual({ funded: true, signature: "sig3", usdc: 1000, sol: 0 });
    expect(claim).toHaveBeenCalledTimes(2);
  });
});

describe("runExternalClaim through the real fundBurner — mocked fetch, calls counted", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("hits the faucet exactly once for two concurrent claims", async () => {
    const fetchMock = mockFetchOnce({ signature: "faucetSig", amount: 1000, sol: 0 }, true);
    const inFlight = { current: false };
    const deps = {
      isExternal: true,
      publicKey: OWNER,
      connection: fakeConnection(),
      claim: fundBurner,
      refreshBalances: vi.fn().mockResolvedValue(undefined),
      inFlight,
    };
    const [first, second] = await Promise.all([runExternalClaim(deps), runExternalClaim(deps)]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(first.funded).toBe(true);
    expect(second.funded).toBe(false);
    vi.unstubAllGlobals();
  });

  it("surfaces a 429 refusal with retryAfterSecs from the Retry-After header", async () => {
    mockFetchOnce({ error: "1 claim per wallet per hour" }, false, "3600");
    const result = await runExternalClaim({
      isExternal: true,
      publicKey: OWNER,
      connection: fakeConnection(),
      claim: fundBurner,
      refreshBalances: vi.fn(),
      inFlight: { current: false },
    });
    expect(result).toEqual({
      funded: false,
      reason: "1 claim per wallet per hour",
      retryAfterSecs: 3600,
    });
    expect(formatRetryAfter(result.funded ? undefined : result.retryAfterSecs)).toBe(
      "try again in ~60 min",
    );
    vi.unstubAllGlobals();
  });
});

describe("no auto-claim — the provider method is only invoked from the tap handler", () => {
  it("WalletProvider never invokes claimMusdc itself", () => {
    const src = readFileSync("src/components/WalletProvider.tsx", "utf8");
    // The method is defined and exposed, but no call site exists in this file:
    // no effect, no connect handler, no page-load path triggers it.
    expect(src).toContain("claimMusdc: () => Promise<FundResult>");
    expect(src).not.toContain("claimMusdc()");
    expect(src).not.toContain("await claimMusdc");
  });

  it("WalletBar invokes claimMusdc only inside the tap handler", () => {
    const src = readFileSync("src/components/WalletBar.tsx", "utf8");
    const calls = src.match(/claimMusdc\(\)/g) ?? [];
    expect(calls).toHaveLength(1);
    const handler = src.slice(src.indexOf("const handleClaim"), src.indexOf("};", src.indexOf("const handleClaim")));
    expect(handler).toContain("await claimMusdc()");
    // The button is the only trigger, and it is disabled while claiming.
    expect(src).toContain('disabled={claim.phase === "claiming"}');
  });
});
