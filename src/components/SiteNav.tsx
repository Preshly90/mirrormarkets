"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ComponentType } from "react";
import { cn } from "@/lib/utils/cn";

/**
 * SiteNav — pill/tab-style primary navigation with a clear active-page
 * state and inline SVG icons (no emoji).
 *
 * Pills scroll horizontally on a phone instead of wrapping and pushing the
 * header around; on wider screens they wrap. The Traders pill carries a
 * small green dot — following profitable forecasters is the main selling
 * point, so it should catch the eye. Transitions honour
 * prefers-reduced-motion.
 */

type NavIconProps = { className?: string };

function IconDiscover({ className }: NavIconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className}>
      <circle cx="12" cy="12" r="9" />
      <polygon points="15.5 8.5 13.5 13.5 8.5 15.5 10.5 10.5" />
    </svg>
  );
}

function IconCreate({ className }: NavIconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 8v8" />
      <path d="M8 12h8" />
    </svg>
  );
}

function IconTraders({ className }: NavIconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className}>
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
      <path d="M16 3.13a4 4 0 0 1 0 7.75" />
    </svg>
  );
}

function IconCopy({ className }: NavIconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className}>
      <rect x="9" y="9" width="13" height="13" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  );
}

function IconPortfolio({ className }: NavIconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className}>
      <rect x="2" y="7" width="20" height="14" rx="2" />
      <path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16" />
    </svg>
  );
}

function IconLeaderboard({ className }: NavIconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className}>
      <circle cx="12" cy="8" r="6" />
      <path d="M15.477 12.89 17 22l-5-3-5 3 1.523-9.11" />
    </svg>
  );
}

function IconAbout({ className }: NavIconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 16v-4" />
      <path d="M12 8h.01" />
    </svg>
  );
}

const NAV: {
  href: string;
  label: string;
  icon: ComponentType<NavIconProps>;
  /** Extra paths that count as this section (e.g. a trader profile). */
  alsoActive?: (pathname: string) => boolean;
  /** Draws the eye: following traders is the main selling point. */
  highlight?: boolean;
}[] = [
  { href: "/discover", label: "Discover", icon: IconDiscover },
  { href: "/create-oracle", label: "Create oracle", icon: IconCreate },
  {
    href: "/traders",
    label: "Traders",
    icon: IconTraders,
    alsoActive: (p) => p.startsWith("/trader/"),
    highlight: true,
  },
  { href: "/copy", label: "Copy", icon: IconCopy },
  { href: "/portfolio", label: "Portfolio", icon: IconPortfolio },
  { href: "/leaderboard", label: "Leaderboard", icon: IconLeaderboard },
  { href: "/about", label: "About", icon: IconAbout },
];

export function SiteNav() {
  const pathname = usePathname();
  return (
    <nav
      aria-label="Primary"
      className="mt-2 flex items-center gap-1.5 overflow-x-auto pb-1 text-sm [scrollbar-width:none] sm:flex-wrap sm:overflow-visible [&::-webkit-scrollbar]:hidden"
    >
      {NAV.map((item) => {
        const active =
          pathname === item.href ||
          pathname.startsWith(`${item.href}/`) ||
          (item.alsoActive?.(pathname) ?? false);
        const Icon = item.icon;
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 py-2 font-medium transition-colors motion-reduce:transition-none",
              active
                ? "border-green-400 bg-green-400/15 font-semibold text-green-300"
                : "border-slate-500/30 text-slate-300 hover:border-green-400/50 hover:bg-white/5 hover:text-white",
            )}
          >
            <Icon className="h-4 w-4 shrink-0" />
            {item.label}
            {item.highlight ? (
              <span
                aria-hidden="true"
                className="h-1.5 w-1.5 shrink-0 rounded-full bg-green-400"
              />
            ) : null}
          </Link>
        );
      })}
    </nav>
  );
}
