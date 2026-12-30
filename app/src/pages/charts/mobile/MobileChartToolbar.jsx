import UIcon from '../../../components/ui/UIcon'
import styles from './MobileCharts.module.css'

/* The thumb-zone control strip under the phone chart. Four doors: chart type,
 * indicators, the watchlist (the scan → tap → chart loop TradingView/Deepvue
 * live on — the watchlist page shares the chart's color group, so tapping a
 * row retargets the chart), and the More sheet (alert / flag / settings /
 * other widgets). 44px+ targets throughout.
 *
 * ⚰️ The timeframe pill led this row until 2026-09-11. It now sits at the
 * top-right of the symbol strip (`MobileSymbolStrip`) — the owner wants this
 * bottom row free for shortcut tools. Don't reintroduce a second timeframe
 * door here.
 *
 * ⭐ (2026-12-09) A FIFTH, OPTIONAL DOOR: Create indicator, one tap (it was the Indicators sheet's first row, two
 * taps). The SAME opener the sheet row and the desktop top bar use (`toolbarApiRef.openCreateIndicator`, through
 * `MobileChartsApp.createIndicator`); shown only when the host hands it `onCreateIndicator` (an account that may use
 * Create Indicator), so a member who cannot use it never sees a dead control.
 *
 * ⭐ (2026-12-22, top-tier audit #6) AN OPTIONAL FULL-SCREEN DOOR at the right end: the chart over the whole screen
 * (and landscape where the browser allows it), pressed again to come back. Here rather than in the range row, whose
 * eight tabs need the row's whole width for 44 px targets; the toolbar stays on screen in full screen, so the way out
 * is where the way in was.
 *
 * A chart on a Journal board has no watchlist page of its own: the host passes no `onOpenWatchlist` and the star is gone.
 */
export const CREATE_INDICATOR_TOOLBAR_LABEL = 'Create indicator'

export default function MobileChartToolbar({ onOpenType, onOpenIndicators, onOpenWatchlist, onOpenMore, indicatorCount = 0, onCreateIndicator = null, fullscreen = false, onToggleFullscreen = null }) {
  return (
    <div className={styles.toolbar} role="toolbar" aria-label="Chart controls" data-testid="mobile-chart-toolbar">
      <button type="button" className={styles.tbBtn} onClick={onOpenType} aria-label="Chart type" aria-haspopup="dialog">
        <UIcon name="chart" size={19} gold={false} />
      </button>
      <button
        type="button"
        className={styles.tbBtn}
        onClick={onOpenIndicators}
        aria-label="Indicators"
        aria-haspopup="dialog"
      >
        {/* Count badge is visual-only: the accessible name stays the stable
            "Indicators" (builderDoor.wire.test queries it by exact name, and
            AT users shouldn't hear a label mutate under them). */}
        <span className={styles.tbIconWrap}>
          <UIcon name="wave" size={19} gold={false} />
          {indicatorCount > 0 && <span className={styles.tbBadge} aria-hidden="true">{indicatorCount}</span>}
        </span>
      </button>
      {typeof onCreateIndicator === 'function' && (
        <button type="button" className={styles.tbBtn} onClick={onCreateIndicator} aria-label={CREATE_INDICATOR_TOOLBAR_LABEL}
          title="Describe an indicator in plain words and build it on this chart" data-testid="mobile-create-indicator">
          <UIcon name="sparkle" size={19} gold={false} />
        </button>
      )}
      {onOpenWatchlist && (
        <button type="button" className={styles.tbBtn} onClick={onOpenWatchlist} aria-label="Watchlist">
          <UIcon name="star" size={19} gold={false} />
        </button>
      )}
      <button type="button" className={styles.tbBtn} onClick={onOpenMore} aria-label="More tools" aria-haspopup="dialog">
        <UIcon name="more" size={19} gold={false} />
      </button>
      {typeof onToggleFullscreen === 'function' && (
        <button type="button" className={styles.tbBtn} onClick={onToggleFullscreen}
          aria-label={fullscreen ? 'Exit full screen' : 'Full screen'} aria-pressed={fullscreen} data-testid="chart-fullscreen">
          <UIcon name={fullscreen ? 'collapse' : 'expand'} size={19} gold={false} />
        </button>
      )}
    </div>
  )
}
