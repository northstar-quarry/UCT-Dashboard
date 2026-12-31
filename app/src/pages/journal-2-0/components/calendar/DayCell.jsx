/**
 * One day of the month: its number, at most two marks (a tilt day, a note, options that expire), what it made and, under
 * that, its trades and the figure the month is coloured by. The tint is that figure too.
 */

import { useLocation, useNavigate } from 'react-router-dom'
import UIcon from '../../../../components/ui/UIcon'
import { useFeatureFlag } from '../../featureFlags'
import {
  dayAmount,
  dayInWords,
  dayMarks,
  dayTile,
  fmtSignedDollar,
  fmtSignedPct,
  fmtSignedR,
} from '../../lib/calendar'
import usePrivacyOn from '../../../../components/a11y/usePrivacyOn'
import styles from './DayCell.module.css'

/** The marks as small quiet icons, two at most. */
export function Marks({ marks }) {
  if (!marks.length) return null
  return (
    <span className={styles.marks}>
      {marks.slice(0, 2).map((m) => (
        <span key={m.key} className={styles.mark} role="img" title={m.words} aria-label={m.words}><UIcon name={m.icon} size={12} gold={false} /></span>
      ))}
    </span>
  )
}

/**
 * @param {Object} props
 * @param {Object|null} props.cell - { date, day, inMonth }
 * @param {Object|undefined} props.summary - { pnlDollar, pnlPercent, rSum, tradeCount, hasNotes }; rSum is null when none of its trades had an R
 * @param {'pct'|'dollar'|'r'} props.mode
 * @param {boolean} props.isToday
 * @param {'closed'|'account'} props.basis
 * @param {''|'narrow'|'tight'} [props.narrow] - how little room the amount has (useNarrowDays)
 * @param {boolean} [props.noted] - the day has a note (`summary` knows it only for a day with trades)
 */
export default function DayCell({ cell, summary, mode = 'pct', isToday = false, basis = 'closed', narrow = '', noted = false }) {
  const navigate = useNavigate()
  const privacy = usePrivacyOn()   // privacy mode: the label never says the dollars either
  const here = useLocation()
  // Tilt is a psychology signal — gate its glyph on the same kill-switch as the
  // Analytics psychology section so the two revert together.
  const psychologyOn = useFeatureFlag('psychology')
  if (!cell) return <div className={styles.blank} />

  const value =
    mode === 'dollar' ? summary?.pnlDollar :
    mode === 'r'      ? summary?.rSum :
                        summary?.pnlPercent

  // `from` lets the day page send the member back where they were (a board holds this calendar too)
  const onClick = () => navigate(`/journal-2-0/calendar/${cell.date}`, { state: { from: here.pathname + here.search } })

  // In account-balance basis, every day carries a real net-liq change (even
  // with no closed trades — open positions still mark to market), so show the
  // $ figure whenever a delta exists. Closed-trade basis keeps the old gate
  // (only days with trades show a number).
  const trades = summary?.tradeCount || 0
  const showPnl = trades > 0 || (basis === 'account' && Number.isFinite(summary?.pnlDollar))
  const marks = dayMarks(summary, { noted, tilt: psychologyOn })
  const tile = dayTile(value, mode)
  const figure = !showPnl ? '' : mode === 'r' ? fmtSignedR(summary.rSum) || '—' : mode === 'pct' ? fmtSignedPct(summary.pnlPercent) : ''
  const said = [
    `${dayInWords(cell.date)}${showPnl ? (privacy ? ', P&L hidden' : `, P&L ${/* privacy: label switched by usePrivacyOn */ fmtSignedDollar(summary.pnlDollar)}`) : ', no trades'}`,
    trades > 0 && `${trades} trade${trades === 1 ? '' : 's'}`,
    ...marks.map((m) => m.words),
  ].filter(Boolean).join(', ')

  return (
    <button
      type="button"
      className={`${styles.cell} ${isToday ? styles.today : ''}`}
      style={tile}
      data-private-tone={tile ? '' : undefined}
      data-date={cell.date}
      data-narrow={narrow || undefined}
      data-quiet={showPnl ? undefined : ''}
      onClick={onClick}
      aria-label={said}
    >
      <span className={styles.head}>
        <span className={styles.day}>{cell.day}</span>
        <Marks marks={marks} />
      </span>
      {showPnl && (
        <span className={styles.body}>
          <span className={styles.pnl} data-private>{dayAmount(summary.pnlDollar, narrow)}</span>
          {(trades > 0 || figure) && (
            <span className={styles.small}>
              {trades > 0 && <span>{trades} trade{trades === 1 ? '' : 's'}</span>}
              {figure && <span>{figure}</span>}
            </span>
          )}
        </span>
      )}
    </button>
  )
}
