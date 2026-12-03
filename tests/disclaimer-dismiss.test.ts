import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  DISCLAIMER_DISMISSED_KEY,
  DISCLOSURE_TEXT,
  dismissDisclaimer,
  isDisclaimerDismissed,
} from "@/components/Disclaimer";

// Regression: the "Please read before trading" box on the market-detail
// page could not be closed — it sat above the trade ticket on every visit.
// The market-page instance is now dismissible (× button, choice remembered
// in localStorage). The footer, About and CopyModal instances are never
// dismissible, so the disclosure always remains reachable in the app.

const DISCLAIMER_SRC = readFileSync("src/components/Disclaimer.tsx", "utf8");
const MARKET_PAGE = readFileSync("src/app/market/[id]/page.tsx", "utf8");
const LAYOUT = readFileSync("src/app/layout.tsx", "utf8");
const ABOUT = readFileSync("src/app/about/page.tsx", "utf8");
const COPY_MODAL = readFileSync("src/components/CopyModal.tsx", "utf8");

/** In-memory localStorage stand-in, sharing one backing store. */
function installWindow(store: Map<string, string>) {
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => {
      store.clear();
    },
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() {
      return store.size;
    },
  };
  (globalThis as Record<string, unknown>).window = {
    localStorage: storage,
  };
}

describe("dismissal persistence (localStorage)", () => {
  let store: Map<string, string>;

  beforeEach(() => {
    store = new Map();
    installWindow(store);
  });

  afterEach(() => {
    delete (globalThis as Record<string, unknown>).window;
  });

  it("uses a clear, stable storage key", () => {
    expect(DISCLAIMER_DISMISSED_KEY).toBe("mm-disclaimer-dismissed");
  });

  it("is not dismissed on first visit", () => {
    expect(isDisclaimerDismissed()).toBe(false);
  });

  it("dismissal hides the box and persists across a remount", () => {
    dismissDisclaimer();
    expect(isDisclaimerDismissed()).toBe(true);
    // A new component instance / page load reads the same browser storage.
    installWindow(store);
    expect(isDisclaimerDismissed()).toBe(true);
    expect(store.get(DISCLAIMER_DISMISSED_KEY)).toBe("1");
  });

  it("never throws without a window (server render)", () => {
    delete (globalThis as Record<string, unknown>).window;
    expect(() => isDisclaimerDismissed()).not.toThrow();
    expect(isDisclaimerDismissed()).toBe(false);
    expect(() => dismissDisclaimer()).not.toThrow();
  });
});

describe("dismissible wiring", () => {
  it("the prop exists and defaults to not dismissible", () => {
    expect(DISCLAIMER_SRC).toContain("dismissible = false");
  });

  it("renders a labelled dismiss button only when dismissible", () => {
    expect(DISCLAIMER_SRC).toContain('aria-label="Dismiss disclosure"');
    expect(DISCLAIMER_SRC).toContain("{dismissible ? (");
  });

  it("reads the stored choice after mount, not during render (no hydration mismatch)", () => {
    expect(DISCLAIMER_SRC).toContain("useEffect(() => {");
    expect(DISCLAIMER_SRC).toContain("isDisclaimerDismissed()");
  });

  it("only the market-detail page instance is dismissible", () => {
    expect(MARKET_PAGE).toContain("<Disclaimer dismissible />");
    expect(LAYOUT).not.toContain("dismissible");
    expect(ABOUT).not.toContain("dismissible");
    expect(COPY_MODAL).not.toContain("dismissible");
  });

  it("the footer still renders the disclosure", () => {
    expect(LAYOUT).toContain("<Disclaimer />");
  });

  it("the disclosure wording is unchanged (verbatim from ARCHITECTURE.md §7.1)", () => {
    expect(DISCLOSURE_TEXT).toEqual([
      "Devnet demo — play money only. All balances are mock USDC (mUSDC) on Solana Devnet. They have no monetary value and can never be withdrawn or converted.",
      "Resolution depends on the market: markets created here through /create-oracle settle by Pyth Network oracle price and no one can change the outcome; other PREDICT markets listed in Discover are resolved manually by their creator (or designated resolver) — check the badge on each market. There is no dispute process in this demo.",
      "No external audit. The PREDICT protocol documentation currently identifies the absence of an external audit. MirrorMarkets itself has not been audited. Do not use it with real funds. This application is a hackathon demonstration on Devnet only and is not mainnet-ready.",
    ]);
  });
});
