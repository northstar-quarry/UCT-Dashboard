import { RANGE_TABS } from '../../../components/chart/rangeTabs'
import haptics from '../../../components/mobile/haptics'
import styles from './MobileCharts.module.css'

/* The range row under the phone chart: 1D 1W 1M 3M YTD 1Y 5Y All (Robinhood's most-used control). Eight tabs and
 * nothing else, so each keeps a 44 px target on a 360 px phone (the full-screen door is in the bottom toolbar).
 *
 * Each tab picks an interval and a window (components/chart/rangeTabs.js); the shell applies it. The active tab is the
 * last range the member picked, shown only while the chart is on that range's interval (`active`), so a pick from the
 * timeframe sheet leaves no tab lit for a range the chart is not drawing.
 */
export default function MobileRangeTabs({ active = null, onPick }) {
  return (
    <div className={styles.rangeRow} data-testid="mobile-range-tabs">
      <div className={styles.rangeTabs} role="tablist" aria-label="Chart range">
        {RANGE_TABS.map((r) => (
          <button
            key={r.key}
            type="button"
            role="tab"
            aria-selected={active === r.key}
            aria-label={r.name}
            className={`${styles.rangeTab} ${active === r.key ? styles.rangeTabActive : ''}`}
            onClick={() => { haptics.tap(); onPick?.(r.key) }}
          >
            {r.label}
          </button>
        ))}
      </div>
    </div>
  )
}
