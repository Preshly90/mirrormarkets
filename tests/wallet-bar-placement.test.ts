import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

// Regression: the WalletBar used to render INSIDE the sticky <header> in
// layout.tsx, so the tall wallet card pinned itself to the top of the
// screen and covered about half a phone while scrolling. The bar is normal
// page content now: it sits below </header> and scrolls away, while the
// header (logo + Connect Wallet + nav) stays sticky. These are source-level
// checks, the same pattern as the no-auto-claim tests in external-claim.

const LAYOUT = readFileSync("src/app/layout.tsx", "utf8");

describe("WalletBar placement — outside the sticky header", () => {
  it("the header is still sticky", () => {
    const headerOpen = LAYOUT.indexOf("<header");
    expect(headerOpen).toBeGreaterThan(-1);
    const headerTag = LAYOUT.slice(headerOpen, LAYOUT.indexOf(">", headerOpen));
    expect(headerTag).toContain("sticky top-0");
  });

  it("the WalletBar renders after the header closes, not inside it", () => {
    const headerClose = LAYOUT.indexOf("</header>");
    const bar = LAYOUT.indexOf("<WalletBar />");
    expect(headerClose).toBeGreaterThan(-1);
    expect(bar).toBeGreaterThan(-1);
    expect(bar).toBeGreaterThan(headerClose);
  });

  it("the WalletBar renders before <main>, in its own max-w-6xl container", () => {
    const bar = LAYOUT.indexOf("<WalletBar />");
    const main = LAYOUT.indexOf("<main");
    expect(bar).toBeGreaterThan(-1);
    expect(main).toBeGreaterThan(bar);
    const container = LAYOUT.slice(LAYOUT.lastIndexOf("<div", bar), bar);
    expect(container).toContain("mx-auto max-w-6xl px-4");
  });

  it("the WalletConnectNotice stays inside the header", () => {
    const headerClose = LAYOUT.indexOf("</header>");
    const notice = LAYOUT.indexOf("<WalletConnectNotice />");
    expect(notice).toBeGreaterThan(-1);
    expect(notice).toBeLessThan(headerClose);
  });
});
