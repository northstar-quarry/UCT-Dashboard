// app/src/pages/charts/grid/GridGlyph.jsx — the four-square grid mark on the Multi chart tab and the
// grid-size button (owner 12-04). Stroke in currentColor, like UIcon's line icons.
export default function GridGlyph({ size = 13, className }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" className={className} aria-hidden="true">
      <rect x="2" y="2" width="5" height="5" rx="1.1" /><rect x="9" y="2" width="5" height="5" rx="1.1" />
      <rect x="2" y="9" width="5" height="5" rx="1.1" /><rect x="9" y="9" width="5" height="5" rx="1.1" />
    </svg>
  )
}
