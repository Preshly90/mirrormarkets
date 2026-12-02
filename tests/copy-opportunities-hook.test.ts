import { describe, expect, it } from "vitest";
import { mapApiOpportunity, opportunitiesUrl, type ApiOpportunity } from "@/hooks/useCopyOpportunities";

// Regression: useCopyOpportunities used to query copy_events directly with
// the anon Supabase client. That table's RLS policy
// ("copy_events read": auth.uid() = follower_id) can never match a wallet
// user — auth.uid() is NULL without a Supabase Auth session — so the
// opportunities list was always empty even when a pending event existed
// server-side (verified live 2026-12-02: the /api route returned the event
// while the browser showed "No pending copy opportunities"). The hook now
// reads GET /api/copy/opportunities; these tests pin the mapping.

const LIVE_ENTRY: ApiOpportunity = {
  event: {
    id: "7dd79a8d-bde1-414d-8668-b551d23b532b",
    leader_trade_id: "294ae52d-0b1a-491b-9892-51f5c4eb361c",
    market_id: 20657844745389,
    proposed_amount_micro: 2500000,
    status: "pending",
    created_at: "2026-12-02T09:27:14.373313+00:00",
  },
  leaderTrade: {
    side: "yes",
    amount_micro: 5000000,
    wallet_address: "2TLJmckmT2m47mZXVSMMkGpEy1fxFrKCYuGPkNzF4C1E",
  },
  market: { name: "Will SOL trade above $73 in the next 2 hours?" },
  leader: { username: null, display_name: null },
};

describe("mapApiOpportunity", () => {
  it("maps a live API entry to the UI shape", () => {
    const o = mapApiOpportunity(LIVE_ENTRY);
    expect(o.id).toBe("7dd79a8d-bde1-414d-8668-b551d23b532b");
    expect(o.leaderTradeId).toBe("294ae52d-0b1a-491b-9892-51f5c4eb361c");
    expect(o.leaderWallet).toBe("2TLJmckmT2m47mZXVSMMkGpEy1fxFrKCYuGPkNzF4C1E");
    expect(o.leaderUsername).toBeNull();
    expect(o.marketId).toBe(20657844745389);
    expect(o.marketName).toBe("Will SOL trade above $73 in the next 2 hours?");
    expect(o.side).toBe("yes");
    expect(o.leaderAmountMicro).toBe(5000000);
    expect(o.proposedAmountMicro).toBe(2500000);
    expect(o.status).toBe("pending");
  });

  it("falls back when the trade/market joins are missing", () => {
    const o = mapApiOpportunity({
      ...LIVE_ENTRY,
      leaderTrade: null,
      market: null,
      leader: null,
    });
    expect(o.leaderWallet).toBe("");
    expect(o.marketName).toBe("Market #20657844745389");
    expect(o.side).toBe("yes");
    expect(o.leaderAmountMicro).toBe(0);
    expect(o.leaderUsername).toBeNull();
  });

  it("prefers the leader display name over the username when set", () => {
    const o = mapApiOpportunity({
      ...LIVE_ENTRY,
      leader: { username: "trader-a", display_name: "Trader A" },
    });
    expect(o.leaderUsername).toBe("trader-a");
  });
});

describe("opportunitiesUrl", () => {
  it("builds the pending URL keyed by wallet address", () => {
    expect(opportunitiesUrl("DDTKmSinatHZiNwTxsQeoUJhaqQTVyoDrwm8X6vqzr1B")).toBe(
      "/api/copy/opportunities?follower=DDTKmSinatHZiNwTxsQeoUJhaqQTVyoDrwm8X6vqzr1B&status=pending",
    );
  });

  it("accepts a terminal status for the history read", () => {
    expect(opportunitiesUrl("DDTKmSinatHZiNwTxsQeoUJhaqQTVyoDrwm8X6vqzr1B", "executed")).toContain(
      "status=executed",
    );
  });
});
