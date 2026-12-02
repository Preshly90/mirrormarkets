/**
 * Disclosure — verbatim text from ARCHITECTURE.md §7.1.
 * Shown in: the footer (every page), the About page, the market-detail page
 * above the trade ticket, and the copy-trade approval modal.
 * Never edit the wording here without updating ARCHITECTURE.md §7.1 too.
 */
import { cn } from "@/lib/utils/cn";

export const DISCLOSURE_TEXT = [
  "Devnet demo — play money only. All balances are mock USDC (mUSDC) on Solana Devnet. They have no monetary value and can never be withdrawn or converted.",
  "Resolution depends on the market: markets created here through /create-oracle settle by Pyth Network oracle price and no one can change the outcome; other PREDICT markets listed in Discover are resolved manually by their creator (or designated resolver) — check the badge on each market. There is no dispute process in this demo.",
  "No external audit. The PREDICT protocol documentation currently identifies the absence of an external audit. MirrorMarkets itself has not been audited. Do not use it with real funds. This application is a hackathon demonstration on Devnet only and is not mainnet-ready.",
] as const;

export function Disclaimer({ className }: { className?: string }) {
  return (
    <aside
      className={cn(
        "rounded-lg border border-amber-400/30 bg-amber-400/5 px-4 py-3 text-sm leading-relaxed text-amber-100/90",
        className,
      )}
    >
      <p className="mb-1 font-semibold text-amber-300">Please read before trading</p>
      {DISCLOSURE_TEXT.map((line) => (
        <p key={line.slice(0, 24)} className="mt-1">
          {line}
        </p>
      ))}
    </aside>
  );
}
