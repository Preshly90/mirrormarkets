import { redirect } from "next/navigation";

/**
 * Landing — Discover is the landing page.
 *
 * Opening / redirects to /discover so there is one canonical markets page
 * instead of a marketing hero duplicating the markets list. The hero's
 * Follow-traders band and the live-activity feed moved to /discover; the
 * demo wallet is provisioned automatically (see WalletBar), and the
 * tagline lives on in the About page and the site metadata.
 */
export default function Home() {
  redirect("/discover");
}
