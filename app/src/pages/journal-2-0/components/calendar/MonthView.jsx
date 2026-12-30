/**
 * Month grid — 7 cols × 4 to 6 rows. Sunday-start.
 */

import { useMemo, useRef } from 'react'
import { buildMonthGrid, dowLabels, isWeekend, todayET } from '../../lib/calendar'
import DayCell from './DayCell'
import useNarrowDays from './useNarrowDays'
import styles from './MonthView.module.css'

export default function MonthView({ year, month, days = [], mode = 'pct', basis = 'closed', noted = null }) {
  const grid = useMemo(() => buildMonthGrid(year, month), [year, month])
  const summaryByDate = useMemo(() => {
    const map = {}
    for (const d of days) map[d.date] = d
    return map
  }, [days])
  const today = todayET()
  const gridRef = useRef(null)
  // The market is shut at the weekend: those two columns are narrow, unless something was traded in one.
  const wide = days.some((d) => d.tradeCount > 0 && isWeekend(d.date))
  const narrow = useNarrowDays(gridRef, 2, wide)   // Sunday first: a Tuesday

  return (
    <div className={styles.wrap} data-weekends={wide ? 'wide' : undefined}>
      <div className={styles.dowRow} aria-hidden="true">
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
            noted={!!cell && !!noted?.has(cell.date)}
          />
        ))}
      </div>
    </div>
  )
}
