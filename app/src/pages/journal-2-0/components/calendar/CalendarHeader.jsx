/**
 * Calendar header: the period with its two arrows and Today, the one view choice, and the period's figures under them.
 */

import { monthLabel, monthOffset, monthShort, fmtSignedDollar, fmtSignedR, todayET, weekLabel, weekOf, weeksIn } from '../../lib/calendar'
import ChoiceMenu from '../../../../components/chart/ChoiceMenu'
import UIcon from '../../../../components/ui/UIcon'
import FigureStrip, { Figure } from './FigureStrip'
import styles from './CalendarHeader.module.css'

const VIEWS = [
  { value: 'month', label: 'Month' },
  { value: 'week', label: 'Week' },
  { value: 'year', label: 'Year' },
]

/** What the P&L is read from (a broker account's choice). */
const BASES = [
  { value: 'account', label: 'Account balance' },
  { value: 'closed', label: 'Closed trades' },
]

/** The period that holds today, in this view's own numbers. */
function nowIn(view, today) {
  if (view === 'week') return weekOf(today)
  const [year, month] = today.split('-').map(Number)
  return view === 'month' ? { year, month } : { year }
}

export default function CalendarHeader({
  view,
  year,
  month,
  week,
  totals,
  unread = false,   // the figures are not known (still loading, or the read failed): a 0 would be a claim
  onViewChange,
  onPeriodChange,
  basis,
  showBasis = false,   // the P&L is read from something else than usual: say so, and let it be turned back
  onBasisChange,
  tools = null,
}) {
  const today = todayET()
  const [periodLabel, shortLabel] =
    view === 'year' ? [String(year), String(year)] :
    view === 'month' ? [monthLabel(year, month), monthShort(year, month)] :
    [weekLabel(year, week || 1), weekLabel(year, week || 1, { bareIn: Number(today.slice(0, 4)) })]

  const onPrev = () => {
    if (view === 'month') {
      const next = monthOffset(year, month, -1)
      onPeriodChange({ year: next.year, month: next.month })
    } else if (view === 'year') {
      onPeriodChange({ year: year - 1 })
    } else {
      const w = (week || 1) - 1
      if (w < 1) onPeriodChange({ year: year - 1, week: weeksIn(year - 1) })
      else onPeriodChange({ year, week: w })
    }
  }
  const onNext = () => {
    if (view === 'month') {
      const next = monthOffset(year, month, 1)
      onPeriodChange({ year: next.year, month: next.month })
    } else if (view === 'year') {
      onPeriodChange({ year: year + 1 })
    } else {
      const w = (week || 1) + 1
      if (w > weeksIn(year)) onPeriodChange({ year: year + 1, week: 1 })
      else onPeriodChange({ year, week: w })
    }
  }

  const now = nowIn(view, today)
  const atNow = now.year === year && (view !== 'month' || now.month === month) && (view !== 'week' || now.week === week)
  const known = !unread && !!totals
  const decided = known ? (totals.winners || 0) + (totals.losers || 0) : 0

  return (
    <div className={styles.wrap}>
      <div className={styles.controlsRow}>
        <div className={styles.periodNav} data-view={view}>
          <button type="button" className={styles.navBtn} onClick={onPrev} aria-label="Previous period" title={`Previous ${view}`}>
            <UIcon name="chevronLeft" size={15} gold={false} />
          </button>
          <span className={styles.periodLabel} aria-live="polite">
            <span className={styles.long}>{periodLabel}</span><span className={styles.short}>{shortLabel}</span>
          </span>
          <button type="button" className={styles.navBtn} onClick={onNext} aria-label="Next period" title={`Next ${view}`}>
            <UIcon name="chevronRight" size={15} gold={false} />
          </button>
        </div>
        <button type="button" className={styles.todayBtn} onClick={() => onPeriodChange(now)} disabled={atNow}>Today</button>

        <div className={styles.choices}>
          {showBasis && (
            <span className={styles.basis}>
              <span className={styles.basisLabel}>P&amp;L from</span>
              <ChoiceMenu ariaLabel="P&L basis" value={basis} options={BASES} onChange={v => onBasisChange?.(v)} />
            </span>
          )}
          <ChoiceMenu ariaLabel="Calendar view" value={view} options={VIEWS} onChange={onViewChange} />
          {tools}
        </div>
      </div>

      <FigureStrip>
        <Figure label="Net P&L" value={known ? fmtSignedDollar(totals.netPnlDollar ?? 0) : '—'} sign={known ? totals.netPnlDollar : 0} money />
        <Figure label="Trades" value={known ? totals.tradeCount ?? 0 : '—'} />
        <Figure label="Win rate" value={known && totals.winRate != null ? `${(totals.winRate * 100).toFixed(0)}%` : '—'}
          note={decided > 0 ? `(${totals.winners} of ${decided})` : null} />
        <Figure label="R" value={known ? fmtSignedR(totals.rSum ?? 0) : '—'} sign={known ? totals.rSum : 0} />
      </FigureStrip>
    </div>
  )
}
