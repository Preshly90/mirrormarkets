import { describe, expect, it, vi } from "vitest";
import { BN } from "@anchor-lang/core";
import type { MarketAccount, PmAmmClient } from "@pm-amm/sdk";
import { PublicKey } from "@solana/web3.js";
import { listMarkets } from "@/lib/predict/markets";

/** Encode a plain number as I80F48 (the on-chain fixed-point format). */
const i80 = (x: number): BN => new BN(2).pow(new BN(48)).mul(new BN(Math.round(x)));

function market(over: Partial<MarketAccount> = {}): MarketAccount {
  const now = Math.floor(Date.now() / 1000);
  const base: Partial<MarketAccount> = {
    authority: PublicKey.default,
    marketId: new BN(1),
    collateralMint: PublicKey.default,
    yesMint: PublicKey.default,
    noMint: PublicKey.default,
    vault: PublicKey.default,
    startTs: new BN(now - 60),
    endTs: new BN(now + 3600),
    lZero: i80(10_000_000),
    reserveYes: i80(500_000_000),
    reserveNo: i80(500_000_000),
    lastAccrualTs: new BN(now),
    cumYesPerShare: new BN(0),
    cumNoPerShare: new BN(0),
    totalYesDistributed: new BN(0),
    totalNoDistributed: new BN(0),
    totalLpShares: new BN(0),
    resolved: false,
    winningSide: 0,
    bump: 255,
    name: [...Buffer.from("Will BTC top $200k?")],
    initialPriceBps: 5000,
    group: PublicKey.default,
    unclaimedExcessYes: new BN(0),
    unclaimedExcessNo: new BN(0),
  };
  return { ...base, ...over } as unknown as MarketAccount;
}

function fakeClient(markets: { publicKey: PublicKey; account: MarketAccount }[]): PmAmmClient {
  return {
    fetchAllMarkets: async () => markets,
  } as unknown as PmAmmClient;
}

describe("listMarkets — oversized marketId resilience", () => {
  it("skips a market whose u64 marketId exceeds MAX_SAFE_INTEGER and still lists the rest", async () => {
    const good = market({ marketId: new BN(267361431037972) });
    // Real devnet example (2026-12-02 probe): 17662681555804724857 > 2^53-1.
    const bad = market({ marketId: new BN("17662681555804724857") });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const views = await listMarkets(
      fakeClient([
        { publicKey: new PublicKey("4vNpgkHkXBeATzsP6de3wwJHi6nR6ZAr68YM3pTLgTN"), account: good },
        { publicKey: new PublicKey("HnFJoaUVYvkdiBhpHfyMD8mpzznvRWgHz5c316GJ8rWA"), account: bad },
      ]),
    );
    expect(views).toHaveLength(1);
    expect(views[0].marketId).toBe(267361431037972);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("skipping market"));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("17662681555804724857"));
    warn.mockRestore();
  });

  it("lists a normal market unchanged", async () => {
    const views = await listMarkets(
      fakeClient([
        { publicKey: new PublicKey("4vNpgkHkXBeATzsP6de3wwJHi6nR6ZAr68YM3pTLgTN"), account: market() },
      ]),
    );
    expect(views).toHaveLength(1);
    expect(views[0].marketId).toBe(1);
    expect(views[0].status).toBe("active");
  });
});
