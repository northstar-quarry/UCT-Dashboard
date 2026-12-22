import { RANGE_TABS } from '../../../components/chart/rangeTabs'
import haptics from '../../../components/mobile/haptics'
import UIcon from '../../../components/ui/UIcon'
import styles from './MobileCharts.module.css'

/* The range row under the phone chart: 1D 1W 1M 3M YTD 1Y 5Y All (Robinhood's most-used control), and the
 * full-screen door at its right end.
 *
 * Each tab picks an interval and a window (components/chart/rangeTabs.js); the shell applies it. The active tab is the
 * last range the member picked, shown only while the chart is on that range's interval (`active`), so a pick from the
 * timeframe sheet leaves no tab lit for a range the chart is not drawing.
 */
export default function MobileRangeTabs({ active = null, onPick, fullscreen = false, onToggleFullscreen = null }) {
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
      {typeof onToggleFullscreen === 'function' && (
        <button
          type="button"
          className={styles.rangeFull}
          aria-label={fullscreen ? 'Exit full screen' : 'Full screen'}
          aria-pressed={fullscreen}
          onClick={onToggleFullscreen}
          data-testid="chart-fullscreen"
        >
          <UIcon name={fullscreen ? 'collapse' : 'expand'} size={17} gold={false} />
        </button>
      )}
    </div>
  )
}
