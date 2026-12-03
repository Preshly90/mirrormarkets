import Link from "next/link";
import { Disclaimer } from "@/components/Disclaimer";
import { supabaseConfigured } from "@/lib/config";

/**
 * About — full disclosure, why the pm-AMM (short version), limitations,
 * and demo instructions.
 */
export default function AboutPage() {
  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-bold text-slate-50">About MirrorMarkets</h1>
        <p className="mt-2 max-w-2xl text-base leading-relaxed text-slate-300">
          MirrorMarkets is a social prediction trading platform on Solana Devnet.
          Discover YES/NO prediction markets, trade them on the PREDICT pm-AMM, follow
          forecasters with verified on-chain records, and copy their trades — each copy
          approved and signed by your own wallet, never automatically.
        </p>
        <p className="mt-3 max-w-2xl text-base font-semibold leading-relaxed text-green-300">
          Don&apos;t just predict. Follow the people who get it right.
        </p>
      </div>

      <Disclaimer dismissible />

      <section>
        <h2 className="text-lg font-bold text-slate-50">Why the pm-AMM?</h2>
        <p className="mt-2 max-w-3xl text-sm leading-relaxed text-slate-300">
          The PREDICT pm-AMM always quotes, so a leader&apos;s trade and a follower&apos;s
          copy both execute instantly — an order book would need a counterparty on the
          other side of every trade, and a new social market has none. Unlike LMSR, the
          pm-AMM&apos;s effective liquidity decays as expiry approaches
          (L_eff = L0·√(T−t)), so prices sharpen toward resolution — exactly what
          short-duration demo markets need. Unlike a constant-product AMM, it is
          purpose-built for binary outcomes: the price curve is the normal-CDF price
          function, and resolution is a first-class program state with a 1:1 claim on
          winning tokens. The trade-offs are honest: a 2% swap fee on the USDC leg,
          creator-controlled resolution on pre-existing PREDICT markets (markets
          created here settle by Pyth oracle price instead), and no external audit yet.
        </p>
      </section>

      <section>
        <h2 className="text-lg font-bold text-slate-50">How it works</h2>
        <ol className="mt-2 max-w-3xl list-decimal space-y-2 pl-6 text-sm leading-relaxed text-slate-300">
          <li>
            <strong className="text-slate-100">Try Demo</strong> provisions a Devnet burner
            wallet in your browser (key in localStorage — devnet play money only). The
            faucet tops it up with 1,000 mUSDC. It does not add SOL, which every trade
            needs for the network fee. If you connect your own wallet instead, you
            can claim the same 1,000 mUSDC manually from the WalletBar — once per
            hour, SOL not included.
          </li>
          <li>
            <strong className="text-slate-100">Discover</strong> lists live PREDICT markets
            with AMM prices, pool liquidity, and expiry countdowns. Click one to inspect
            it and trade YES or NO.
          </li>
          <li>
            Every trade shows a live quote (official pm-AMM math, 2% fee, 1% slippage
            tolerance), is re-quoted fresh before signing, executes from your own wallet,
            and is verified on-chain with a Solscan link.
          </li>
          <li>
            <strong className="text-slate-100">Follow</strong> a trader to see their verified
            trades in your feed. <strong className="text-slate-100">Copy</strong> lets you
            set a ratio, caps, and categories — then each copy is a manual approval you
            sign yourself.
          </li>
          <li>
            <strong className="text-slate-100">Portfolio</strong> shows balances, positions,
            and trade history; <strong className="text-slate-100">Leaderboard</strong> ranks
            traders on verified results only, with minimum-sample gating.
          </li>
        </ol>
      </section>

      <section>
        <h2 className="text-lg font-bold text-slate-50">Limitations — read honestly</h2>
        <ul className="mt-2 max-w-3xl list-disc space-y-2 pl-6 text-sm leading-relaxed text-slate-300">
          <li>
            <strong className="text-slate-100">Devnet only.</strong> All tokens are mock USDC
            with no monetary value. Nothing here can be withdrawn, converted, or used with
            real funds.
          </li>
          <li>
            <strong className="text-slate-100">Resolution depends on the market.</strong> Markets
            created here through /create-oracle settle by Pyth Network oracle price
            and no one can change the outcome; other PREDICT markets are resolved
            manually by their creator. There is no dispute process.
          </li>
          <li>
            <strong className="text-slate-100">No external audit.</strong> The PREDICT
            protocol documentation currently identifies the absence of an external audit.
            MirrorMarkets itself has not been audited. This app is not mainnet-ready.
          </li>
          {supabaseConfigured() ? null : (
            <li>
              <strong className="text-slate-100">Social features need Supabase.</strong> Until
              the project is configured, profiles, follows, feeds, copy opportunities, and
              the position index degrade gracefully — on-chain trading still works.
            </li>
          )}
          <li>
            <strong className="text-slate-100">Burner keys live in localStorage.</strong> Anyone
            with DevTools access to this browser can take the play funds. Never use this
            pattern for real funds.
          </li>
          <li>
            <strong className="text-slate-100">Devnet RPC is rate-limited.</strong> Market
            lists refresh every 15 seconds and pause when the tab is hidden.
          </li>
        </ul>
      </section>

      <section>
        <h2 className="text-lg font-bold text-slate-50">Judge demo</h2>
        <p className="mt-2 max-w-3xl text-sm leading-relaxed text-slate-300">
          The 10-step judge walkthrough — landing → Try Demo → Trader A&apos;s profile →
          Follow → copy settings → leader trade → feed → copy → verify both signatures →
          portfolio — is documented with exact clicks and expected outcomes in{" "}
          <code className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[0.9em]">docs/JUDGE_DEMO.md</code>{" "}
          in the repo.
        </p>
        <div className="mt-4 flex flex-wrap gap-3">
          <Link
            href="/discover"
            className="rounded-md bg-green-500 px-4 py-2 font-semibold text-white hover:bg-green-600"
          >
            Discover markets
          </Link>
          <Link
            href="/copy"
            className="rounded-md border border-slate-500/30 px-4 py-2 font-semibold text-slate-100 hover:border-green-400/50 hover:text-green-300"
          >
            Copy trading
          </Link>
        </div>
      </section>
    </div>
  );
}
