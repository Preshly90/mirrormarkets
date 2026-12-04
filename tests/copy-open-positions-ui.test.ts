import { describe, expect, it, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import {
  buildLeaderPositions,
  canCopyPosition,
  findOriginalBuyTradeId,
  positionSizeMicro,
  positionStatusLabel,
  type LeaderPositionRow,
  type LeaderTradeRow,
} from "@/hooks/useLeaderPositions";
import { loadLocalCopySettings } from "@/lib/copy/settings-sync";

// Copy open positions — UI side (trader profile). Worker A owns the POST
// endpoint (tests/copy-open-positions.test.ts); this file owns the
// position -> original-buy resolution, the copy gate, and the page wiring.
// The position -> leaderTradeId resolution and the gate are pure and
// unit-tested here; the page wiring (POST, CopyModal, gating in JSX) is
// pinned by source-level checks below — the same pattern as
// wallet-bar-placement.test.ts, because the vitest environment is node
// (no jsdom / testing-library).

const TRADES: LeaderTradeRow[] = [
  { id: "copy-trade", marketId: 1, side: "yes", isCopy: true, createdAt: "2026-12-01T00:00:00Z" },
  { id: "later-buy", marketId: 1, side: "yes", isCopy: false, createdAt: "2026-12-02T00:00:00Z" },
  { id: "first-buy", marketId: 1, side: "yes", isCopy: false, createdAt: "2026-12-01T10:00:00Z" },
  { id: "no-buy", marketId: 1, side: "no", isCopy: false, createdAt: "2026-12-01T09:00:00Z" },
  { id: "other-market", marketId: 2, side: "yes", isCopy: false, createdAt: "2026-12-01T08:00:00Z" },
];

const ROWS: LeaderPositionRow[] = [
  {
    marketId: 1,
    side: "yes",
    yesBalanceMicro: 5_000_000,
    noBalanceMicro: 0,
    costBasisMicro: 2_500_000,
    avgEntryPriceBps: 5000,
    claimed: false,
  },
  {
    marketId: 2,
    side: "no",
    yesBalanceMicro: 0,
    noBalanceMicro: 3_000_000,
    costBasisMicro: 1_500_000,
    avgEntryPriceBps: 4000,
    claimed: false,
  },
  {
    marketId: 3,
    side: "yes",
    yesBalanceMicro: 0,
    noBalanceMicro: 0,
    costBasisMicro: 0,
    avgEntryPriceBps: null,
    claimed: false,
  },
];

function marketFor(marketId: number) {
  if (marketId === 1) return { name: "Will SOL rise?", status: "active" as const };
  if (marketId === 2) return { name: "Will BTC fall?", status: "resolved" as const };
  return null;
}

describe("findOriginalBuyTradeId", () => {
  it("returns the earliest non-copy buy for the market + side", () => {
    expect(findOriginalBuyTradeId(TRADES, 1, "yes")).toBe("first-buy");
  });

  it("skips copy trades even when they are earliest", () => {
    expect(findOriginalBuyTradeId(TRADES, 1, "yes")).not.toBe("copy-trade");
  });

  it("matches side and market exactly", () => {
    expect(findOriginalBuyTradeId(TRADES, 1, "no")).toBe("no-buy");
    expect(findOriginalBuyTradeId(TRADES, 2, "yes")).toBe("other-market");
    expect(findOriginalBuyTradeId(TRADES, 2, "no")).toBeNull();
  });

  it("returns null when the only trades are copies", () => {
    const copiesOnly: LeaderTradeRow[] = [
      { id: "c1", marketId: 9, side: "yes", isCopy: true, createdAt: "2026-12-01T00:00:00Z" },
    ];
    expect(findOriginalBuyTradeId(copiesOnly, 9, "yes")).toBeNull();
  });

  it("returns null when there are no trades at all", () => {
    expect(findOriginalBuyTradeId([], 1, "yes")).toBeNull();
  });
});

describe("positionSizeMicro / positionStatusLabel", () => {
  it("reads the balance for the position's side", () => {
    expect(positionSizeMicro(ROWS[0])).toBe(5_000_000);
    expect(positionSizeMicro(ROWS[1])).toBe(3_000_000);
  });

  it("labels active/resolved/expired/unknown markets", () => {
    expect(positionStatusLabel("active")).toBe("Open");
    expect(positionStatusLabel("resolved")).toBe("Resolved");
    expect(positionStatusLabel("expired")).toBe("Expired");
    expect(positionStatusLabel(null)).toBe("Closed");
  });
});

describe("buildLeaderPositions", () => {
  it("enriches rows with market state and the original buy trade", () => {
    const out = buildLeaderPositions(ROWS, TRADES, marketFor);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({
      marketId: 1,
      marketName: "Will SOL rise?",
      side: "yes",
      sizeMicro: 5_000_000,
      costBasisMicro: 2_500_000,
      avgEntryPriceBps: 5000,
      isOpen: true,
      statusLabel: "Open",
      leaderTradeId: "first-buy",
    });
    expect(out[1]).toMatchObject({
      marketId: 2,
      marketName: "Will BTC fall?",
      side: "no",
      isOpen: false,
      statusLabel: "Resolved",
      leaderTradeId: null, // no non-copy NO buy on market 2 in TRADES
    });
  });

  it("omits zero-balance rows — nothing is held, nothing to copy", () => {
    const out = buildLeaderPositions(ROWS, TRADES, marketFor);
    expect(out.map((p) => p.marketId)).not.toContain(3);
  });

  it("sorts open positions first", () => {
    const out = buildLeaderPositions([ROWS[1], ROWS[0]], TRADES, marketFor);
    expect(out[0].marketId).toBe(1);
    expect(out[1].marketId).toBe(2);
  });

  it("treats a market missing from the live list as closed", () => {
    const out = buildLeaderPositions(ROWS, TRADES, () => null);
    expect(out.every((p) => !p.isOpen)).toBe(true);
    expect(out[0].statusLabel).toBe("Closed");
    expect(out[0].marketName).toBe("Market #1");
  });
});

describe("canCopyPosition", () => {
  const base = {
    authenticated: true,
    following: true,
    ownProfile: false,
    isOpen: true,
    leaderTradeId: "first-buy",
  };

  it("shows the button when following + signed in + open + original buy known", () => {
    expect(canCopyPosition(base)).toBe(true);
  });

  it("hides the button when not following", () => {
    expect(canCopyPosition({ ...base, following: false })).toBe(false);
  });

  it("hides the button when not signed in", () => {
    expect(canCopyPosition({ ...base, authenticated: false })).toBe(false);
  });

  it("hides the button on your own profile", () => {
    expect(canCopyPosition({ ...base, ownProfile: true })).toBe(false);
  });

  it("hides the button when the market is closed", () => {
    expect(canCopyPosition({ ...base, isOpen: false })).toBe(false);
  });

  it("hides the button when no original buy trade exists", () => {
    expect(canCopyPosition({ ...base, leaderTradeId: null })).toBe(false);
  });
});

describe("loadLocalCopySettings", () => {
  const realStorage = (globalThis as { localStorage?: unknown }).localStorage;

  afterEach(() => {
    if (realStorage === undefined) {
      delete (globalThis as { localStorage?: unknown }).localStorage;
    } else {
      (globalThis as { localStorage?: unknown }).localStorage = realStorage;
    }
  });

  function stubStorage(value: string | null) {
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: () => value,
    };
  }

  it("returns the demo preset when nothing is saved", () => {
    stubStorage(null);
    const s = loadLocalCopySettings();
    expect(s.copyRatioBps).toBe(5000);
    expect(s.maxPerTradeMicro).toBe(5_000_000);
    expect(s.maxExposureMicro).toBe(25_000_000);
    expect(s.minTradeMicro).toBe(100_000);
    expect(s.categories).toEqual(["Crypto"]);
    expect(s.enabled).toBe(true);
  });

  it("returns saved settings when present", () => {
    stubStorage(
      JSON.stringify({
        copyRatioBps: 2500,
        maxPerTradeMicro: 2_000_000,
        maxExposureMicro: 10_000_000,
        minTradeMicro: 50_000,
        categories: ["Sports"],
        enabled: false,
      }),
    );
    const s = loadLocalCopySettings();
    expect(s.copyRatioBps).toBe(2500);
    expect(s.maxPerTradeMicro).toBe(2_000_000);
    expect(s.enabled).toBe(false);
  });

  it("self-heals a stale 0 back to the preset instead of passing 0 on", () => {
    stubStorage(
      JSON.stringify({
        copyRatioBps: 5000,
        maxPerTradeMicro: 0,
        maxExposureMicro: 0,
        minTradeMicro: 0,
        categories: ["Crypto"],
        enabled: true,
      }),
    );
    const s = loadLocalCopySettings();
    expect(s.maxPerTradeMicro).toBe(5_000_000);
    expect(s.maxExposureMicro).toBe(25_000_000);
    expect(s.minTradeMicro).toBe(100_000);
  });

  it("falls back to the preset on corrupt JSON", () => {
    stubStorage("{not json");
    expect(loadLocalCopySettings().copyRatioBps).toBe(5000);
  });
});

// --- Page wiring (source-level; node test env has no DOM renderer) ---

const PAGE = readFileSync("src/app/trader/[address]/page.tsx", "utf8");
const HOOK = readFileSync("src/hooks/useLeaderPositions.ts", "utf8");
const squashed = PAGE.replace(/\s+/g, " ");

describe("trader profile — Open positions section", () => {
  it("has an Open positions section between Verified performance and Recent activity", () => {
    const perf = PAGE.indexOf(">Verified performance<");
    const open = PAGE.indexOf(">Open positions<");
    const activity = PAGE.indexOf(">Recent activity<");
    expect(perf).toBeGreaterThan(-1);
    expect(open).toBeGreaterThan(perf);
    expect(activity).toBeGreaterThan(open);
  });

  it("links each position's market to its market page", () => {
    expect(PAGE).toContain("`/market/${p.marketId}`");
  });

  it("shows side, size, cost basis and average price per row", () => {
    expect(PAGE).toContain("formatMusdc(p.sizeMicro)");
    expect(PAGE).toContain("formatMusdc(p.costBasisMicro)");
    expect(PAGE).toContain("formatPrice(p.avgEntryPriceBps / 10000)");
  });

  it("labels closed positions and says copying is unavailable for them", () => {
    expect(PAGE).toContain("p.statusLabel");
    expect(PAGE).toContain("copying is unavailable for closed markets");
  });

  it("gates the copy button through canCopyPosition on all five conditions", () => {
    expect(PAGE).toContain("canCopyPosition({");
    expect(PAGE).toContain("authenticated,");
    expect(PAGE).toContain("following,");
    expect(PAGE).toContain("ownProfile,");
    expect(PAGE).toContain("isOpen: p.isOpen,");
    expect(PAGE).toContain("leaderTradeId: p.leaderTradeId,");
  });

  it("keeps the manual-approval wording on the section", () => {
    expect(squashed).toContain(
      "you review a fresh quote and sign it yourself, nothing is copied automatically",
    );
  });

  it("posts { leaderTradeId } to /api/copy/opportunities with the SIWS token", () => {
    expect(PAGE).toContain('"/api/copy/opportunities"');
    expect(PAGE).toContain('method: "POST"');
    expect(PAGE).toContain("JSON.stringify({ leaderTradeId: position.leaderTradeId })");
    expect(PAGE).toContain("getSiwsToken(publicKey.toBase58())");
    expect(PAGE).toContain("authorization: `Bearer ${token}`");
  });

  it("disables the button with a Creating… state while the request is in flight", () => {
    expect(PAGE).toContain("Creating…");
    expect(PAGE).toContain("disabled={creatingKey === key}");
  });

  it("shows the server's error message inline on failure", () => {
    expect(PAGE).toContain("Could not create the copy opportunity:");
    expect(PAGE).toContain("{copyError ? (");
  });

  it("opens CopyModal with the returned opportunity and refreshes positions after execution", () => {
    expect(PAGE).toContain("mapApiOpportunity(raw)");
    expect(PAGE).toContain("<CopyModal");
    expect(PAGE).toContain("opportunity={selected}");
    expect(PAGE).toContain("market={selectedMarket}");
    expect(PAGE).toContain("settings={settings}");
    expect(PAGE).toContain("onExecuted={() => void refreshPositions()}");
  });

  it("does not touch the follow logic, stats, or feed", () => {
    // The follow handler and stats/feed hooks are unchanged: the only
    // additions are the positions hook, the copy handler, and the section.
    expect(PAGE).toContain("async function toggleFollow()");
    expect(PAGE).toContain("useTraderStats(address)");
    expect(PAGE).toContain("useFeed(null, 20)");
  });
});

describe("useLeaderPositions — read path", () => {
  it("reads positions and trades from the Supabase client like the Portfolio page", () => {
    expect(HOOK).toContain('.from("positions")');
    expect(HOOK).toContain('.from("trades")');
    expect(HOOK).toContain('.eq("wallet_address", address)');
  });

  it("only resolves confirmed, non-copy buys for the original trade", () => {
    expect(HOOK).toContain('.eq("status", "confirmed")');
    expect(HOOK).toContain("!t.isCopy");
  });
});
