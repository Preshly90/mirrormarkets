import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import Link from "next/link";
import "./globals.css";
import { ConnectWalletButton } from "@/components/ConnectWalletButton";
import { SolanaWalletProvider } from "@/components/SolanaWalletProvider";
import { WalletConnectNotice } from "@/components/WalletConnectNotice";
import { WalletProvider } from "@/components/WalletProvider";
import { WalletBar } from "@/components/WalletBar";
import { Disclaimer } from "@/components/Disclaimer";
import { FooterDisclosures } from "@/components/FooterDisclosures";
import { MirrorMark } from "@/components/MirrorMark";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "MirrorMarkets — Don't just predict. Follow the people who get it right.",
  description:
    "Social prediction trading on Solana Devnet (PREDICT pm-AMM). Discover markets, trade YES/NO with play-money mUSDC, follow forecasters, and copy their trades with your own wallet.",
};

const NAV = [
  { href: "/discover", label: "Discover" },
  { href: "/create-oracle", label: "Create oracle" },
  { href: "/traders", label: "Traders" },
  { href: "/copy", label: "Copy" },
  { href: "/portfolio", label: "Portfolio" },
  { href: "/leaderboard", label: "Leaderboard" },
  { href: "/about", label: "About" },
];

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        <SolanaWalletProvider>
          <WalletProvider>
            <header className="sticky top-0 z-40 border-b border-slate-500/20 bg-[#0B1220]/90 backdrop-blur">
              <div className="mx-auto max-w-6xl px-4 pt-3">
                {/* Row 1: logo left, Connect Wallet right — always on one
                    row at every width, so the button is top-right and never
                    buried under the nav on a phone. */}
                <div className="flex items-center justify-between gap-2">
                  <Link href="/" className="flex shrink-0 items-baseline gap-2">
                    <span className="text-xl font-bold tracking-tight text-slate-50">
                      Mirror<span className="text-green-400">Markets</span>
                    </span>
                    <span className="hidden rounded-full border border-slate-500/30 px-2 py-0.5 text-[11px] text-slate-400 sm:inline">
                      Solana Devnet · mUSDC play money
                    </span>
                  </Link>
                  <div className="flex shrink-0 items-center gap-2">
                    <span className="hidden text-[11px] leading-tight text-slate-400 md:inline">
                      Devnet only —<br />
                      connect a Devnet wallet
                    </span>
                    <ConnectWalletButton />
                  </div>
                </div>
                {/* Wallet-not-installed notice (only renders when a selected
                    wallet is missing or a connect attempt failed). */}
                <WalletConnectNotice />
                {/* Row 2: nav scrolls horizontally on a phone instead of
                    wrapping and pushing the button around. */}
                <nav className="mt-2 flex items-center gap-1 overflow-x-auto pb-1 text-sm sm:flex-wrap sm:overflow-visible">
                  {NAV.map((item) => (
                    <Link
                      key={item.href}
                      href={item.href}
                      className="shrink-0 whitespace-nowrap rounded-lg px-3 py-2 text-slate-300 hover:bg-white/5 hover:text-white"
                    >
                      {item.label}
                    </Link>
                  ))}
                </nav>
              </div>
            </header>

            {/* WalletBar scrolls away with the page: it used to live inside
                the sticky header, so the tall wallet card pinned itself to
                the top of the screen and covered about half a phone while
                scrolling. The header (logo + Connect Wallet + nav) stays
                sticky; this bar is normal page content now. Same container
                styling as before, just relocated below the header. */}
            <div className="mx-auto max-w-6xl px-4 pt-3 pb-3">
              <WalletBar />
            </div>

          <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:py-8">{children}</main>

          <footer className="border-t border-slate-500/20 bg-[#0B1220]">
            <div className="mx-auto max-w-6xl px-4 py-6">
              {/* Brand lockup: the Mirror mark + wordmark (same styling as
                  the header). Sits at the top of the footer, above the
                  disclaimer. */}
              <div className="mb-4 flex items-center gap-2.5">
                <MirrorMark className="h-9 w-9 shrink-0" />
                <span className="text-lg font-bold tracking-tight text-slate-50">
                  Mirror<span className="text-green-400">Markets</span>
                </span>
              </div>
              <Disclaimer dismissible />
              <FooterDisclosures />
              <p className="mt-4 text-xs leading-relaxed text-slate-500">
                MirrorMarkets is a hackathon demonstration built 2–8 Dec 2026 for the Solana
                Perps and Prediction Markets hackathon. It integrates with the PREDICT pm-AMM
                program on Solana Devnet only. Nothing here is audited or mainnet-ready, and
                nothing here is financial advice.
              </p>
            </div>
          </footer>
          </WalletProvider>
        </SolanaWalletProvider>
      </body>
    </html>
  );
}
