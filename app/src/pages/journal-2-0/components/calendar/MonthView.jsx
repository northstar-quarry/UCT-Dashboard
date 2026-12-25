/**
 * Month grid — 7 cols × 5/6 rows. Sunday-start.
 */

import { useMemo, useRef } from 'react'
import { buildMonthGrid, dowLabels, isWeekend, todayET } from '../../lib/calendar'
import DayCell from './DayCell'
import useNarrowDays from './useNarrowDays'
import styles from './MonthView.module.css'

export default function MonthView({ year, month, days = [], mode = 'pct', basis = 'closed' }) {
  const grid = useMemo(() => buildMonthGrid(year, month), [year, month])
  const summaryByDate = useMemo(() => {
    const map = {}
    for (const d of days) map[d.date] = d
    return map
  }, [days])
  const today = todayET()
  const gridRef = useRef(null)
  const narrow = useNarrowDays(gridRef, 2)   // Sunday first: a Tuesday
  // The market is shut at the weekend: on a board those two columns are narrow, unless something was traded in one.
  const wide = days.some((d) => d.tradeCount > 0 && isWeekend(d.date))

  return (
    <div className={styles.wrap} data-weekends={wide ? 'wide' : undefined}>
      <div className={styles.dowRow}>
        {dowLabels().map((d) => (
          <div key={d} className={styles.dowLabel}>{d.charAt(0) + d.slice(1).toLowerCase()}</div>
        ))}
      </div>
      <div className={styles.grid} ref={gridRef}>
        {grid.flat().map((cell, i) => (
          <DayCell
            key={cell?.date || `blank-${i}`}
            cell={cell}
            summary={cell ? summaryByDate[cell.date] : undefined}
            mode={mode}
            basis={basis}
            narrow={narrow}
            isToday={cell?.date === today}
          />
        ))}
      </div>
    </div>
  )
}
