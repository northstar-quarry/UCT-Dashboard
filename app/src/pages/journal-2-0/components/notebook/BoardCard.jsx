import { memo, useMemo } from 'react'
import { Link } from 'react-router-dom'
import StockChart from '../../../../components/StockChart'
import useOwnChartLook from '../../../../components/chart/pane/useOwnChartLook'
import { notePath } from '../../../../hooks/useNoteBacklinks'
import { dateWord } from '../../../../lib/journal-2-0/format'
import p from './library/parts.module.css'
import s from './page.module.css'
import styles from './SetupsBoard.module.css'
import { planRoleColor } from '../../lib/planColors'
import useChartCanvas from '../../lib/useChartCanvas'
import { useThemeVersion } from '../../../../lib/theme'
import { money, distanceText, STATE_LABEL } from '../../lib/blocks/setupsBoardText'

/**
 * Wave 13 lane 13J -- one card of the active setups board: a live mini-chart of the symbol
 * with the member's own lines (read-only), the distance to the entry in % and in R, and the
 * days in setup. Every number comes from the server (`setups_board.py`, which reads the
 * levels through `plan_extract`); this file only renders them.
 *
 * ⛔ THE MULTI-CHART GRID'S RECIPE, AND ITS HERD-SAFETY INVARIANTS (CLAUDE.md, Multi-Chart
 * Grid Mode). The chart mounts only when the board's mount queue admits it (`mounted`), and
 * it hands its slot back through `onBarsReady`. It is StockChart in the grid cell's lite
 * profile with `backgroundWarm={false}` (no per-chart all-timeframe warm chain, which does
 * DIRECT fetches) and no deep warm. Streams ride the shared pools (`liveUpdates` default):
 * never a per-card stream. Warming is the board's job, through the prefetch module.
 */

const NEVER = () => false
const ROLE_LABEL = { entry: 'Entry', stop: 'Stop', target: 'Target' }

// The distance and state words live in lib/blocks/setupsBoardText.js, shared with the daily prep pack's
// key levels block; distanceText is re-exported here because the board's tests import it from this file.
export { distanceText }

/** The member's lines as StockChart price lines. Pure. */
export function planPriceLines(card, canvas = null) {
  return ['entry', 'stop', 'target']
    .filter((role) => typeof card?.[role] === 'number')
    .map((role) => ({ price: card[role], color: planRoleColor(role, canvas), lineWidth: 1, lineStyle: 2, title: ROLE_LABEL[role] }))
}

/** Calendar days since the plan's note was created (the server counts them, ET). */
export function daysText(days) {
  if (days === 0) return 'New today'
  return days === 1 ? '1 day in setup' : `${days} days in setup`
}

/** The last price and what it is: live, or the close of a day. Pure. */
export function lastPrice(card) {
  if (card.price == null) return null
  if (card.priceSource === 'live') return { name: 'Live', value: money(card.price) }
  return { name: card.priceAsOf ? `Close, ${dateWord(card.priceAsOf)}` : 'Close', value: money(card.price) }
}

/** The distance without the state's own word where the card already says it ("Triggered" stands beside the symbol). Pure. */
export function besideState(card) {
  const lead = `${STATE_LABEL[card.state]} · `
  const text = distanceText(card)
  return text.startsWith(lead) ? text.slice(lead.length) : text
}

function BoardCard({ card, mounted, onBarsReady, onFindSimilar }) {
  const theme = useThemeVersion(), canvas = useChartCanvas()
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `theme`: the colours are read off the page
  const priceLines = useMemo(() => planPriceLines(card, canvas), [card, canvas, theme])
  // The member's main chart: its settings, indicators and look (owner 2026-12-19).
  const ownLook = useOwnChartLook()
  const days = card.daysInSetup
  const last = /* privacy: price */ lastPrice(card)
  return (
    <li className={styles.card} data-board-card={card.symbol} data-state={card.state} data-tour="setups-card">
      <div className={styles.cardHead}>
        <span className={styles.symbol}>{card.symbol}</span>
        {/* The SERVER says which card is the sample's (`example`); never inferred here. Its chart is left out of the
            overnight matching by design, so nothing on it promises a match. */}
        {card.example && <span className={s.word} data-example="">Example</span>}
        {card.state !== 'no_price' && <span className={styles.state} data-state={card.state}>{STATE_LABEL[card.state] || card.state}</span>}
        {days != null && <span className={styles.days}>{daysText(days)}</span>}
      </div>
      <p className={styles.distance} data-distance="" data-tour="setups-distance">{besideState(card)}</p>
      {/* `--widget-canvas`: while its bars load the chart waits on the ground it will be drawn on. */}
      <div className={styles.chart} data-chart-mounted={mounted ? 'yes' : 'no'} style={canvas ? { '--widget-canvas': canvas } : undefined}>
        {mounted ? (
          <StockChart {...ownLook.look} settingsOverride={ownLook.settingsOverride} onSettingsPersist={ownLook.onSettingsPersist} viewLockKey={null}
            sym={card.symbol}
            tf="D"
            height="100%"
            priceLines={priceLines}
            showDrawingTools={false}
            showSavedDrawings={false}
            hideReplay
            hidePatterns
            hideCompare
            hideCountdown
            disablePatterns
            backgroundWarm={false}
            deepWarm={false}
            onBarsReady={onBarsReady}
            hotkeysActive={NEVER}
            hideWatermark
            hideJournalOverlay
            carryDragPlacement={false}
            rightPadBars={6}
            dailyDefaultBars={90}
            volumeSeparatePane
            volumePaneHeightPct={12}
            hideExtHoursToolbarToggle
            // Found by the wave-13 integration walk (13X) at 390px: the shared A/L/%
            // scale-toggle (StockChart.jsx's `hideScaleToggle` veto) renders at 11px
            // tall in this card's lite profile, under the --tap-min touch floor. Same
            // host-chrome-veto shape as `TradeBeforeAfter.jsx`'s identical fix -- a
            // read-only mini-chart this small never needs an A/L/% picker.
            hideScaleToggle
          />
        ) : (
          <span className="sr-only">Loading the chart…</span>
        )}
      </div>
      <dl className={styles.levels}>
        {['entry', 'stop', 'target'].map((role) => (
          <div key={role} data-role={role}>
            <dt>{ROLE_LABEL[role]}</dt>
            <dd>{/* privacy: price level */ money(card[role])}</dd>
          </div>
        ))}
        {last && <div data-role="last"><dt>{last.name}</dt><dd>{/* privacy: price */ last.value}</dd></div>}
      </dl>
      <div className={styles.cardFoot}>
        <Link className={styles.noteLink} to={notePath(card.noteId)} data-tour="setups-note" title={card.noteTitle || undefined}>
          {card.noteTitle || 'Untitled note'}
        </Link>
        {onFindSimilar && card.similarEmbedKey && !(card.similarNeverMatched || card.example) && (
          <button type="button" className={`${p.btn} ${p.ghost}`}
            aria-label={`Find more like ${card.symbol}`} data-tour="setups-similar"
            onClick={() => onFindSimilar({ noteId: card.noteId, embedKey: card.similarEmbedKey, symbol: card.symbol })}>
            Find more like this
          </button>
        )}
      </div>
    </li>
  )
}

export default memo(BoardCard)
