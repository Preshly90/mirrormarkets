import Link from "next/link";
import { FOLLOW_CTA } from "@/lib/follow/cta";

/**
 * FollowBand — hero-level call to action for following top traders.
 *
 * Following profitable forecasters is MirrorMarkets' main selling point,
 * so this band sits directly under the hero: a bold headline, one line of
 * copy, and two first-class actions. Both links are plain navigation —
 * /traders (profiles, where Follow is SIWS-gated) and /copy (manual,
 * per-trade approval). Nothing here signs, follows, or copies anything.
 */
export function FollowBand() {
  return (
    <section
      aria-label="Follow top traders"
      className="rounded-2xl border border-green-400/30 bg-green-400/5 px-5 py-6 sm:px-8 sm:py-7"
    >
      <div className="flex flex-col items-start gap-5 lg:flex-row lg:items-center lg:justify-between lg:gap-8">
        <div className="max-w-2xl">
          <p className="text-xs font-bold uppercase tracking-[0.18em] text-green-300">
            Follow top traders
          </p>
          <h2 className="mt-2 text-2xl font-bold tracking-tight text-slate-50 sm:text-3xl">
            Follow traders who win — and copy them.
          </h2>
          <p className="mt-2 text-sm leading-relaxed text-slate-300 sm:text-base">
            Every record here is verified on-chain — accuracy, realized P&amp;L,
            resolved predictions. Follow a forecaster and copy their trades, each
            one signed by your own wallet. Nothing is copied automatically.
          </p>
        </div>
        <div className="flex w-full shrink-0 flex-col gap-3 sm:w-auto sm:flex-row lg:flex-col xl:flex-row">
          <Link
            href={FOLLOW_CTA.primary.href}
            className="flex min-h-[48px] items-center justify-center rounded-lg bg-green-500 px-7 py-3 text-base font-semibold text-white shadow-lg shadow-green-500/25 transition hover:bg-green-600"
          >
            {FOLLOW_CTA.primary.label} →
          </Link>
          <Link
            href={FOLLOW_CTA.secondary.href}
            className="flex min-h-[48px] items-center justify-center rounded-lg border border-slate-500/30 px-7 py-3 text-base font-semibold text-slate-100 transition hover:border-green-400/50 hover:text-green-300"
          >
            {FOLLOW_CTA.secondary.label} →
          </Link>
        </div>
      </div>
    </section>
  );
}
