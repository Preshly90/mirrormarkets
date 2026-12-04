import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

// Site cleanup (Dec 2026, user order from his phone):
// (a) the judge walkthrough is removed from the site,
// (b) / redirects to /discover, which is now the landing page,
// (c) the header nav is pill/tab-style with icons and an active state.
// Docs (docs/JUDGE_DEMO.md, SUBMISSION.md) are submission materials, not
// the site, and are intentionally untouched — these checks only cover
// on-site files.

const ABOUT = readFileSync("src/app/about/page.tsx", "utf8");
const LEADERBOARD = readFileSync("src/app/leaderboard/page.tsx", "utf8");
const LANDING = readFileSync("src/app/page.tsx", "utf8");
const DISCOVER = readFileSync("src/app/discover/page.tsx", "utf8");
const LAYOUT = readFileSync("src/app/layout.tsx", "utf8");
const SITE_NAV = readFileSync("src/components/SiteNav.tsx", "utf8");

describe("judge breakdown removed from the site", () => {
  it("About has no Judge demo section or judge walkthrough mention", () => {
    expect(ABOUT).not.toMatch(/judge/i);
    expect(ABOUT).not.toContain("walkthrough");
  });

  it("Leaderboard no longer frames the demo wallets as a judge walkthrough", () => {
    expect(LEADERBOARD).not.toMatch(/judge/i);
    expect(LEADERBOARD).not.toContain("walkthrough");
    // The wallets are still described honestly as illustrative demo accounts.
    expect(LEADERBOARD).toContain("illustrative demo accounts");
  });

  it("the landing page has no judge mention left", () => {
    expect(LANDING).not.toMatch(/judge/i);
  });

  it("About keeps the devnet / play-money disclosures and limitations", () => {
    expect(ABOUT).toContain("<Disclaimer dismissible />");
    expect(ABOUT).toContain("Limitations — read honestly");
    expect(ABOUT).toContain("Devnet only.");
    expect(ABOUT).toContain("No external audit.");
  });
});

describe("landing page is Discover", () => {
  it("/ redirects to /discover (one canonical markets page, no duplicated view)", () => {
    expect(LANDING).toContain('redirect("/discover")');
    expect(LANDING).toContain('from "next/navigation"');
  });

  it("the old marketing hero is gone from /", () => {
    expect(LANDING).not.toContain("Don&apos;t just predict");
    expect(LANDING).not.toContain("Try Demo");
    expect(LANDING).not.toContain("Trending markets");
  });

  it("Discover keeps the bold Follow-traders band first", () => {
    expect(DISCOVER).toContain("<FollowBand />");
    expect(DISCOVER).toContain('import { FollowBand } from "@/components/FollowBand"');
  });

  it("Discover keeps the live-activity feed", () => {
    expect(DISCOVER).toContain("Live activity");
    expect(DISCOVER).toContain('<FeedList items={feedItems} loading={feedLoading} scope="platform" />');
  });
});

describe("pill navigation (SiteNav)", () => {
  const DESTINATIONS: [string, string][] = [
    ["/discover", "Discover"],
    ["/create-oracle", "Create oracle"],
    ["/traders", "Traders"],
    ["/copy", "Copy"],
    ["/portfolio", "Portfolio"],
    ["/leaderboard", "Leaderboard"],
    ["/about", "About"],
  ];

  it("keeps every existing destination", () => {
    for (const [href, label] of DESTINATIONS) {
      expect(SITE_NAV).toContain(`href: "${href}"`);
      expect(SITE_NAV).toContain(`label: "${label}"`);
    }
  });

  it("marks the active page (usePathname + aria-current)", () => {
    expect(SITE_NAV).toContain("usePathname");
    expect(SITE_NAV).toContain('aria-current={active ? "page" : undefined}');
    // Active pill is visibly distinct: green border + green tint.
    expect(SITE_NAV).toContain("border-green-400 bg-green-400/15");
  });

  it("uses inline SVG icons, no emoji", () => {
    expect(SITE_NAV).toContain("<svg");
    expect(SITE_NAV).toContain('aria-hidden="true"');
    expect(SITE_NAV).not.toMatch(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u);
  });

  it("is pill-shaped and scrolls horizontally on small screens", () => {
    expect(SITE_NAV).toContain("rounded-full");
    expect(SITE_NAV).toContain("overflow-x-auto");
    expect(SITE_NAV).toContain("sm:flex-wrap");
  });

  it("respects prefers-reduced-motion", () => {
    expect(SITE_NAV).toContain("motion-reduce:transition-none");
  });

  it("the layout renders SiteNav inside the sticky header", () => {
    expect(LAYOUT).toContain('import { SiteNav } from "@/components/SiteNav"');
    const headerStart = LAYOUT.indexOf("<header");
    const headerEnd = LAYOUT.indexOf("</header>");
    expect(headerStart).toBeGreaterThan(-1);
    expect(headerEnd).toBeGreaterThan(headerStart);
    expect(LAYOUT.slice(headerStart, headerEnd)).toContain("<SiteNav />");
  });
});
