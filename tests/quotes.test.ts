import { describe, expect, it } from "vitest";
import { BN } from "@anchor-lang/core";
import type { MarketAccount } from "@pm-amm/sdk";
import { PublicKey } from "@solana/web3.js";
import { getTradeQuote, isQuoteStale, QUOTE_MAX_AGE_SECS } from "@/lib/predict/quotes";
import { micro } from "@/lib/predict/units";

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

describe("getTradeQuote (official quoteSwap/minOutput only)", () => {
  it("quotes a live market: out > 0, fee = 2% of input, minOutput < out", () => {
    const q = getTradeQuote(market(), "usdcToYes", micro(1_000_000));
    expect(q.outMicro).toBeGreaterThan(0);
    expect(q.feeMicro).toBe(20_000); // 2% of 1_000_000
    expect(q.minOutMicro).toBeLessThan(q.outMicro);
    expect(q.minOutMicro).toBe(Math.floor((q.outMicro * 9900) / 10_000)); // 1% slippage
    expect(q.avgPrice).toBeGreaterThan(0);
    expect(q.amountInMicro).toBe(1_000_000);
    expect(q.slippageBps).toBe(100);
  });

  it("quotes the NO side too, with the same 2% fee", () => {
    const q = getTradeQuote(market(), "usdcToNo", micro(2_000_000));
    expect(q.outMicro).toBeGreaterThan(0);
    expect(q.feeMicro).toBe(40_000);
  });

  it("throws for a resolved market", () => {
    expect(() => getTradeQuote(market({ resolved: true, winningSide: 1 }), "usdcToYes", micro(1_000_000))).toThrow(
      /resolved or expired/,
    );
  });

  it("throws for an expired market", () => {
    const now = Math.floor(Date.now() / 1000);
    expect(() =>
      getTradeQuote(market({ endTs: new BN(now - 10) }), "usdcToYes", micro(1_000_000)),
    ).toThrow(/resolved or expired/);
  });
});

describe("isQuoteStale", () => {
  it("a fresh quote is not stale; one older than 30s is", () => {
    const q = getTradeQuote(market(), "usdcToYes", micro(1_000_000));
    expect(QUOTE_MAX_AGE_SECS).toBe(30);
    expect(isQuoteStale(q)).toBe(false);
    expect(isQuoteStale(q, q.quotedAtSecs + 31)).toBe(true);
    expect(isQuoteStale(q, q.quotedAtSecs + 30)).toBe(false);
  });
});
