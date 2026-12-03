/**
 * MirrorMark — the MirrorMarkets logo mark (Concept 1, chosen by the user).
 *
 * A bold "M" in light slate above a mirror line, reflected below as a "W"
 * in brand green — an exact vertical mirror across y=33. Flat brand
 * colours only (green #22c55e, slate #94a3b8/#e2e8f0), no gradients, no
 * text inside the mark. Renders on the dark #0B1220 footer background and
 * reads clearly at footer size (~32–40px).
 */
export function MirrorMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 64 64"
      className={className}
      role="img"
      aria-label="MirrorMarkets logo"
    >
      {/* mirror line */}
      <line
        x1="8"
        y1="33"
        x2="56"
        y2="33"
        stroke="#94a3b8"
        strokeWidth="1.5"
        strokeLinecap="round"
        opacity="0.55"
      />
      {/* upper M */}
      <polyline
        points="12,28 12,12 22,22 32,12 42,22 52,12 52,28"
        fill="none"
        stroke="#e2e8f0"
        strokeWidth="5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {/* reflection (W), green, slightly dimmed */}
      <polyline
        points="12,38 12,54 22,44 32,54 42,44 52,54 52,38"
        fill="none"
        stroke="#22c55e"
        strokeWidth="5"
        strokeLinecap="round"
        strokeLinejoin="round"
        opacity="0.8"
      />
    </svg>
  );
}
