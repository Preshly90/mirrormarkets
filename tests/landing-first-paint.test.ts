/**
 * landing-first-paint — the welcome pass must never show a false empty
 * state on first paint.
 *
 * These tests render to static markup (no browser): useEffect never runs,
 * so what renders IS the first paint — the hook's initial state and the
 * component's initial branch. That is exactly the bug being fixed: hooks
 * that started with loading=false rendered "no history" / "no activity"
 * before any fetch had happened.
 */
import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: Record<string, unknown>) =>
    createElement(
      "a",
      {
        href: typeof href === "string" ? href : "#",
        ...(props as Record<string, unknown>),
      },
      children as never,
    ),
}));

import { useTraderStats } from "@/hooks/useTraderStats";
import { useFeed } from "@/hooks/useFeed";
import { TraderCard } from "@/components/TraderCard";
import { FeedList } from "@/components/FeedList";

const TRADER_A = "2TLJmckmT2m47mZXVSMMkGpEy1fxFrKCYuGPkNzF4C1E";

function TraderStatsProbe({ address }: { address: string | null }) {
  const { loading } = useTraderStats(address);
  return createElement("span", null, loading ? "loading" : "idle");
}

function FeedProbe() {
  const { loading } = useFeed(null);
  return createElement("span", null, loading ? "loading" : "idle");
}

describe("hook initial loading state (first paint)", () => {
  it("useTraderStats starts loading when an address is present", () => {
    const html = renderToStaticMarkup(createElement(TraderStatsProbe, { address: TRADER_A }));
    expect(html).toContain("loading");
  });

  it("useTraderStats starts idle when there is no address to fetch", () => {
    const html = renderToStaticMarkup(createElement(TraderStatsProbe, { address: null }));
    expect(html).toContain("idle");
  });

  it("useFeed starts loading (a fetch is in flight on mount)", () => {
    const html = renderToStaticMarkup(createElement(FeedProbe));
    expect(html).toContain("loading");
  });
});

describe("TraderCard first paint", () => {
  it("shows a neutral skeleton — never 'insufficient data' — while stats load", () => {
    const html = renderToStaticMarkup(
      createElement(TraderCard, {
        trader: { address: TRADER_A, label: "Trader A", role: "Established forecaster" },
      }),
    );
    expect(html).toContain("Loading trader stats");
    expect(html).not.toContain("Insufficient data");
    expect(html).not.toContain("no verified trade history yet");
  });

  it("with no address there is nothing to load, so no skeleton", () => {
    const html = renderToStaticMarkup(
      createElement(TraderCard, {
        trader: { address: null, label: "Trader X", role: "No address yet" },
      }),
    );
    expect(html).not.toContain("Loading trader stats");
    expect(html).toContain("Address is provisioned in this browser");
  });
});

describe("FeedList first paint", () => {
  it("shows a skeleton while loading, never the empty state", () => {
    const html = renderToStaticMarkup(
      createElement(FeedList, { items: [], loading: true, scope: "platform" }),
    );
    expect(html).toContain("Loading activity");
    expect(html).not.toContain("No activity yet");
    expect(html).not.toContain("Quiet right now");
  });

  it("platform empty state is warm, explains the feed, and shows a labelled example", () => {
    const html = renderToStaticMarkup(
      createElement(FeedList, { items: [], loading: false, scope: "platform" }),
    );
    expect(html).not.toContain("No activity yet");
    expect(html).toContain("Quiet right now");
    expect(html).toContain("across MirrorMarkets");
    // The example entry is clearly labelled and uses a real verified trade.
    expect(html).toContain("Example");
    expect(html).toContain("Will SOL trade above $73 in the next 2 hours?");
    expect(html).toContain("5GhhdueBHsZzRYB9DsbAK3Hka5GAbGkypEJ6MX4QHUFovyDApbkcRETRYkYYvXr3JgdTatomx9SomE5PV6abxGQS");
  });

  it("followed empty state keeps the followed-traders meaning, without a platform claim", () => {
    const html = renderToStaticMarkup(createElement(FeedList, { items: [], loading: false }));
    expect(html).not.toContain("No activity yet");
    expect(html).toContain("Nothing here yet");
    expect(html).toContain("traders you follow");
    expect(html).not.toContain("across MirrorMarkets");
  });
});
