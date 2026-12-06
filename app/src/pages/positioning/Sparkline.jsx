// app/src/pages/positioning/Sparkline.jsx — a reading's trailing year as a tiny line over its
// typical 3-year band (10th..90th percentile). Outside the band = unusual for this reading.
// Inks are CSS (Positioning.module.css), so the line follows the theme. The SVG stretches to
// its column; the end dot is HTML so it stays round at any width.
import { sparkGeometry } from './positioningComposite'
import styles from './Positioning.module.css'

const W = 120
const H = 28

export default function Sparkline({ values, band, tone = '', label }) {
  const geo = sparkGeometry(values, band, W, H)
  if (!geo) return <span className={styles.sparkEmpty} aria-hidden="true" />
  return (
    <span className={styles.sparkWrap} role="img" aria-label={label} title={label}>
      <svg className={styles.spark} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
        {geo.band && <rect className={styles.sparkBand} x="0" y={geo.band.y} width={W} height={geo.band.h} />}
        <path className={styles.sparkLine} d={geo.d} vectorEffect="non-scaling-stroke" />
      </svg>
      <span
        className={`${styles.sparkDot} ${tone}`}
        style={{ left: `${(geo.last.x / W) * 100}%`, top: `${(geo.last.y / H) * 100}%` }}
        aria-hidden="true"
      />
    </span>
  )
}
