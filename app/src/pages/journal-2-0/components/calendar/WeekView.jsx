/**
 * Week view: Monday to Sunday, a card a day with its P&L and count. On a phone the days are rows. The whole card opens
 * the day.
 */

import { useMemo, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import {
  cellBackground,
  dowLabels,
  fmtSignedDollar,
  fmtSignedPct,
  fmtSignedR,
  isWeekend,
  todayET,
  weekDays,
} from '../../lib/calendar'
import UIcon from '../../../../components/ui/UIcon'
import useNarrowDays from './useNarrowDays'
import styles from './WeekView.module.css'

const DOWS = dowLabels().map((d) => d.charAt(0) + d.slice(1).toLowerCase())

export default function WeekView({ year, week, days = [], mode = 'pct', basis = 'closed' }) {
  const navigate = useNavigate()
  const here = useLocation()
  const dates = useMemo(() => weekDays(year, week), [year, week])
  const summaryByDate = useMemo(() => {
    const m = {}
    for (const d of days) m[d.date] = d
    return m
  }, [days])
  const today = todayET()
  const rowRef = useRef(null)
  const narrow = useNarrowDays(rowRef, 1)
  // The market is shut at the weekend: those two columns are narrow, unless something was traded in one.
  const wide = days.some((d) => d.tradeCount > 0 && isWeekend(d.date))
  const nothing = (date) => {
    if (basis === 'account') return '—'
    if (date > today || isWeekend(date)) return ''
    return date === today ? 'No trades yet' : 'No trades'
  }

  return (
    <div className={styles.row} ref={rowRef} data-weekends={wide ? 'wide' : undefined} data-narrow={narrow ? '' : undefined}>
      {dates.map((date, i) => {
        const summary = summaryByDate[date]
        const value =
          mode === 'dollar' ? summary?.pnlDollar :
          mode === 'r'      ? summary?.rSum :
                              summary?.pnlPercent
        const bg = cellBackground(value, mode)
        // Account basis: every snapshot day has a real net-liq change, so it is shown even with no closed trades (open
        // positions still mark to market).
        const showPnl = summary?.tradeCount > 0 || (basis === 'account' && Number.isFinite(summary?.pnlDollar))
        return (
          <div
            key={date}
            className={`${styles.dayCard} ${date === today ? styles.today : ''}`}
            style={{ background: bg !== 'transparent' ? bg : undefined }} data-private-tone
          >
            <button
              type="button"
              className={styles.headBtn}
              onClick={() => navigate(`/journal-2-0/calendar/${date}`, { state: { from: here.pathname + here.search } })}
            >
              <span className={styles.dowLabel}>{DOWS[(i + 1) % 7]}</span>{' '}
              <span className={styles.dayNum}>{Number(date.slice(8, 10))}</span>
              {summary?.hasNotes && (
                <span className={styles.notesBadge} title="Has notes"><UIcon name="edit" size={12} gold={false} /></span>
              )}
            </button>
            {showPnl ? (
              <div className={styles.summary}>
                <div className={styles.pnl} data-private>{fmtSignedDollar(summary.pnlDollar, narrow ? 0 : 2)}</div>
                <div className={styles.subtle}>
                  <span>{fmtSignedPct(summary.pnlPercent)}</span>
                  {summary.tradeCount > 0 && <span>{fmtSignedR(summary.rSum)}</span>}
                </div>
                {summary.tradeCount > 0 && (
                  <div className={styles.count}>
                    <span>{summary.tradeCount} trade{summary.tradeCount === 1 ? '' : 's'}</span>
                    <span>{summary.winners}W/{summary.losers}L</span>
                  </div>
                )}
              </div>
            ) : (
              <div className={styles.empty}>{nothing(date)}</div>
            )}
          </div>
        )
      })}
    </div>
  )
}
