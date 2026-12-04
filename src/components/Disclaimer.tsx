/**
 * Disclosure — verbatim text from ARCHITECTURE.md §12.12.
 * Shown in: the footer (every page), the About page, the market-detail page
 * above the trade ticket, and the copy-trade approval modal.
 * Never edit the wording here without updating ARCHITECTURE.md §12.12 too.
 *
 * Dismissal: every instance is dismissible — a reader can close the notice
 * once read and it stays closed in that browser (localStorage, one shared
 * key, so dismissing it anywhere hides it everywhere). The footer also
 * renders a small "Disclosures" link that clears the dismissal and brings
 * the notice back, so the disclosure is never unreachable in the app.
 * Instances sync through window events, so dismissing on one part of a page
 * hides the others on that page without a reload.
 */
"use client";

import { useEffect, useState } from "react";
import { cn } from "@/lib/utils/cn";

export const DISCLOSURE_TEXT = [
  "Devnet demo — play money only. All balances are mock USDC (mUSDC) on Solana Devnet. They have no monetary value and can never be withdrawn or converted.",
  "Resolution depends on the market: markets created here through /create-oracle settle by Pyth Network oracle price and no one can change the outcome; other PREDICT markets listed in Discover are resolved manually by their creator (or designated resolver) — check the badge on each market. Oracle-settled markets can be challenged before they settle (bond-backed, decided on-chain); creator-resolved markets have no dispute process.",
  "No external audit. The PREDICT protocol documentation currently identifies the absence of an external audit. MirrorMarkets itself has not been audited. Do not use it with real funds. This application is a hackathon demonstration on Devnet only and is not mainnet-ready.",
] as const;

/** localStorage key remembering that the reader dismissed the disclosure. */
export const DISCLAIMER_DISMISSED_KEY = "mm-disclaimer-dismissed";

/**
 * Window events keeping every mounted Disclaimer instance in sync, so a
 * dismissal (or re-show) on one part of a page applies to the others on
 * that page without a reload.
 */
export const DISCLAIMER_DISMISSED_EVENT = "mm:disclaimer-dismissed";
export const DISCLAIMER_SHOWN_EVENT = "mm:disclaimer-shown";

/** Tell mounted instances the dismissal changed. Never throws. */
function broadcastDismissal(eventName: string): void {
  try {
    if (
      typeof window !== "undefined" &&
      typeof window.dispatchEvent === "function"
    ) {
      window.dispatchEvent(new Event(eventName));
    }
  } catch {
    // No event system (server render, test stand-in) — nothing to sync.
  }
}

/** True when this browser has dismissed the disclosure. Never throws. */
export function isDisclaimerDismissed(): boolean {
  try {
    return (
      typeof window !== "undefined" &&
      window.localStorage.getItem(DISCLAIMER_DISMISSED_KEY) === "1"
    );
  } catch {
    return false;
  }
}

/** Remember the dismissal in this browser. Never throws. */
export function dismissDisclaimer(): void {
  try {
    window.localStorage.setItem(DISCLAIMER_DISMISSED_KEY, "1");
  } catch {
    // Storage unavailable (private mode, etc.) — the box just reappears.
  }
  broadcastDismissal(DISCLAIMER_DISMISSED_EVENT);
}

/**
 * Forget the dismissal so the disclosure shows again (the footer
 * "Disclosures" link). Never throws.
 */
export function showDisclaimer(): void {
  try {
    window.localStorage.removeItem(DISCLAIMER_DISMISSED_KEY);
  } catch {
    // Storage unavailable — nothing stored to clear.
  }
  broadcastDismissal(DISCLAIMER_SHOWN_EVENT);
}

export function Disclaimer({
  className,
  dismissible = false,
}: {
  className?: string;
  /** Show a dismiss control; the choice persists in localStorage. */
  dismissible?: boolean;
}) {
  const [dismissed, setDismissed] = useState(false);
  const [mounted, setMounted] = useState(false);

  // The stored choice lives in localStorage, which only exists in the
  // browser: read it after mount so the server render and the first client
  // paint match (no hydration mismatch).
  useEffect(() => {
    setMounted(true);
    if (dismissible) setDismissed(isDisclaimerDismissed());
  }, [dismissible]);

  // Stay in sync with dismissals and re-shows from other instances on the
  // same page (the footer "Disclosures" link, another Disclaimer box).
  useEffect(() => {
    if (!dismissible) return;
    if (typeof window === "undefined") return;
    const onDismissed = () => setDismissed(true);
    const onShown = () => setDismissed(false);
    window.addEventListener(DISCLAIMER_DISMISSED_EVENT, onDismissed);
    window.addEventListener(DISCLAIMER_SHOWN_EVENT, onShown);
    return () => {
      window.removeEventListener(DISCLAIMER_DISMISSED_EVENT, onDismissed);
      window.removeEventListener(DISCLAIMER_SHOWN_EVENT, onShown);
    };
  }, [dismissible]);

  if (dismissible && mounted && dismissed) return null;

  return (
    <aside
      className={cn(
        "relative rounded-lg border border-amber-400/30 bg-amber-400/5 px-4 py-3 text-sm leading-relaxed text-amber-100/90",
        className,
      )}
    >
      {dismissible ? (
        <button
          type="button"
          aria-label="Dismiss disclosure"
          title="Dismiss disclosure"
          onClick={() => {
            dismissDisclaimer();
            setDismissed(true);
          }}
          className="absolute right-2 top-2 rounded px-2 py-0.5 text-lg leading-none text-amber-300/70 hover:bg-white/5 hover:text-amber-200"
        >
          ×
        </button>
      ) : null}
      <p
        className={cn(
          "mb-1 font-semibold text-amber-300",
          dismissible && "pr-8",
        )}
      >
        Please read before trading
      </p>
      {DISCLOSURE_TEXT.map((line) => (
        <p key={line.slice(0, 24)} className="mt-1">
          {line}
        </p>
      ))}
    </aside>
  );
}
