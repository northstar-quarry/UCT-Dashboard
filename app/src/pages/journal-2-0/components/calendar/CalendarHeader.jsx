/**
 * Calendar header — view pills, period navigation, totals strip,
 * intensity-mode toggle.
 */

import { monthLabel, monthOffset, fmtSignedDollar, fmtSignedR, weekLabel, weeksIn } from '../../lib/calendar'
import ChoiceMenu from '../../../../components/chart/ChoiceMenu'
import styles from './CalendarHeader.module.css'

// UCT Signature: each choice is a dropdown (ChoiceMenu, the Charts menus' own), never a row of pills.
const VIEWS = [
  { value: 'year', label: 'Year' },
  { value: 'month', label: 'Month' },
  { value: 'week', label: 'Week' },
]

const MODES = [
  { value: 'pct', label: 'Percent' },
  { value: 'dollar', label: 'Dollars' },
  { value: 'r', label: 'R multiple' },
]

const BASES = [
  { value: 'account', label: 'Account balance' },
  { value: 'closed', label: 'Closed trades' },
]

export default function CalendarHeader({
  view,
  year,
  month,
  week,
  totals,
  unread = false,   // the read failed: the figures are unknown, and a 0 would be a claim
  mode,
  onViewChange,
  onPeriodChange,
  onModeChange,
  basis,
  showBasisToggle = false,
  onBasisChange,
  tools = null,
}) {
  const periodLabel =
    view === 'year' ? String(year) :
    view === 'month' ? monthLabel(year, month) :
    weekLabel(year, week || 1)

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

  const winRatePct =
    totals && totals.winRate != null
      ? `${(totals.winRate * 100).toFixed(0)}%`
      : '—'

  return (
    <div className={styles.wrap}>
      <div className={styles.controlsRow}>
        <ChoiceMenu ariaLabel="Calendar view" value={view} options={VIEWS} onChange={onViewChange} />

        <div className={styles.periodNav}>
          <button type="button" className={styles.navBtn} onClick={onPrev} aria-label="Previous period">‹</button>
          <span className={styles.periodLabel}>{periodLabel}</span>
          <button type="button" className={styles.navBtn} onClick={onNext} aria-label="Next period">›</button>
        </div>

        {showBasisToggle && (
          <div className={styles.modeGroup}>
            <span className={styles.modeLabel}>P&amp;L basis</span>
            <ChoiceMenu ariaLabel="P&L basis" value={basis} options={BASES} onChange={v => onBasisChange?.(v)} />
          </div>
        )}

        <div className={styles.modeGroup}>
          <span className={styles.modeLabel}>Color by</span>
          <ChoiceMenu ariaLabel="Color by" value={mode} options={MODES} onChange={onModeChange} />
        </div>
        {tools}
      </div>

      <div className={styles.totalsRow}>
        <Stat label="Net P&L" value={unread ? '—' : fmtSignedDollar(totals?.netPnlDollar ?? 0)} positive={totals?.netPnlDollar > 0} negative={totals?.netPnlDollar < 0} money />
        <Stat label="Trades" value={unread ? '—' : totals?.tradeCount ?? 0} />
        <Stat label="Winners" value={unread ? '—' : totals?.winners ?? 0} />
        <Stat label="Losers" value={unread ? '—' : totals?.losers ?? 0} />
        <Stat label="Win rate" value={winRatePct} />
        <Stat label="R-sum" value={unread ? '—' : fmtSignedR(totals?.rSum ?? 0)} positive={totals?.rSum > 0} negative={totals?.rSum < 0} />
      </div>
    </div>
  )
}

function Stat({ label, value, positive, negative, money = false }) {
  return (
    <div className={styles.stat}>
      <span className={styles.statLabel}>{label}</span>
      <span
        className={`${styles.statValue} ${positive ? styles.pos : ''} ${negative ? styles.neg : ''}`}
        data-private={money || undefined}
      >
        {value}
      </span>
    </div>
  )
}
