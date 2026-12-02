/**
 * Follow-trader call-to-action targets.
 *
 * These are internal app routes only. A CTA never bypasses sign-in:
 * /traders leads to trader profiles, where Follow is SIWS-gated, and
 * /copy requires the follower's own signature for every copied trade.
 * Nothing here authorises an automatic copy.
 */
export const FOLLOW_CTA = {
  primary: { label: "Follow top traders", href: "/traders" },
  secondary: { label: "Set up copy trading", href: "/copy" },
} as const;

/** True for internal app routes ("/..."), never an external URL. */
export function isInternalAppRoute(href: string): boolean {
  return href.startsWith("/") && !href.startsWith("//");
}
