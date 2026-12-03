/**
 * Footer "Disclosures" link — the way back to the trading disclosure after
 * a reader dismisses it. The disclosure is dismissible everywhere, so this
 * small link is what keeps it reachable: it only shows while the disclosure
 * is dismissed, and tapping it clears the dismissal (the footer Disclaimer
 * instance — and any other mounted one — reappears via the shown event).
 */
"use client";

import { useEffect, useState } from "react";
import {
  DISCLAIMER_SHOWN_EVENT,
  DISCLAIMER_DISMISSED_EVENT,
  isDisclaimerDismissed,
  showDisclaimer,
} from "@/components/Disclaimer";

export function FooterDisclosures() {
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    setDismissed(isDisclaimerDismissed());
    const onDismissed = () => setDismissed(true);
    const onShown = () => setDismissed(false);
    window.addEventListener(DISCLAIMER_DISMISSED_EVENT, onDismissed);
    window.addEventListener(DISCLAIMER_SHOWN_EVENT, onShown);
    return () => {
      window.removeEventListener(DISCLAIMER_DISMISSED_EVENT, onDismissed);
      window.removeEventListener(DISCLAIMER_SHOWN_EVENT, onShown);
    };
  }, []);

  if (!dismissed) return null;

  return (
    <button
      type="button"
      onClick={() => showDisclaimer()}
      title="Show the trading disclosure again"
      className="mt-3 text-xs text-slate-500 underline underline-offset-2 hover:text-slate-300"
    >
      Disclosures
    </button>
  );
}
