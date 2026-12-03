import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

// Regression: the footer had no brand mark — just the disclaimer and a
// paragraph. The user picked the Mirror concept (bold slate "M" above a
// mirror line, reflected below as a green "W") and asked for it in the
// footer as a lockup with the MirrorMarkets wordmark, above the disclaimer.

const MIRROR_MARK_SRC = readFileSync("src/components/MirrorMark.tsx", "utf8");
const LAYOUT = readFileSync("src/app/layout.tsx", "utf8");

describe("footer logo (Mirror mark)", () => {
  it("MirrorMark renders the mirror mark: M, mirror line, green W reflection", () => {
    // Upper M (slate) and its green W reflection, mirrored across y=33.
    expect(MIRROR_MARK_SRC).toContain('points="12,28 12,12 22,22 32,12 42,22 52,12 52,28"');
    expect(MIRROR_MARK_SRC).toContain('points="12,38 12,54 22,44 32,54 42,44 52,54 52,38"');
    expect(MIRROR_MARK_SRC).toContain('stroke="#e2e8f0"');
    expect(MIRROR_MARK_SRC).toContain('stroke="#22c55e"');
    // The mirror line between them.
    expect(MIRROR_MARK_SRC).toContain('y1="33"');
    expect(MIRROR_MARK_SRC).toContain('y2="33"');
  });

  it("MirrorMark is flat brand colours only, no gradients, no text in the mark", () => {
    expect(MIRROR_MARK_SRC).not.toMatch(/linearGradient|radialGradient/);
    expect(MIRROR_MARK_SRC).not.toContain("<text");
    expect(MIRROR_MARK_SRC).toContain('viewBox="0 0 64 64"');
  });

  it("MirrorMark has an accessible label so the mark is checkable", () => {
    expect(MIRROR_MARK_SRC).toContain('role="img"');
    expect(MIRROR_MARK_SRC).toContain('aria-label="MirrorMarkets logo"');
  });

  it("the footer renders the mark + wordmark lockup above the disclaimer", () => {
    expect(LAYOUT).toContain('import { MirrorMark } from "@/components/MirrorMark"');
    const footerStart = LAYOUT.indexOf("<footer");
    expect(footerStart).toBeGreaterThan(-1);
    const footer = LAYOUT.slice(footerStart);
    const markAt = footer.indexOf("<MirrorMark");
    const disclaimerAt = footer.indexOf("<Disclaimer");
    expect(markAt).toBeGreaterThan(-1);
    expect(disclaimerAt).toBeGreaterThan(-1);
    // Lockup sits at the top of the footer, above the disclaimer.
    expect(markAt).toBeLessThan(disclaimerAt);
    // Wordmark matches the header: "Mirror" slate, "Markets" green.
    const lockup = footer.slice(markAt, disclaimerAt);
    expect(lockup).toContain("Mirror");
    expect(lockup).toContain("Markets");
    expect(lockup).toContain("text-green-400");
    // Footer size (~36px), not the full 64px viewBox.
    expect(lockup).toContain("h-9 w-9");
  });

  it("the header wordmark is untouched", () => {
    const headerStart = LAYOUT.indexOf("<header");
    const headerEnd = LAYOUT.indexOf("</header>");
    const header = LAYOUT.slice(headerStart, headerEnd);
    expect(header).toContain("Mirror");
    expect(header).toContain("Markets");
    expect(header).not.toContain("MirrorMark");
  });
});
