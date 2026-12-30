/**
 * The small month beside a day: pick another day. Its arrows only turn the month; the day changes when one is picked.
 */

import { useMemo, useState } from 'react'
import { buildMonthGrid, dayInWords, dowLabels, monthLabel, monthOffset, todayET } from '../../lib/calendar'
import UIcon from '../../../../components/ui/UIcon'
import styles from './MiniMonthNav.module.css'

export default function MiniMonthNav({ date, onDay }) {
  const [turned, setTurned] = useState(null)   // the month turned to, for as long as this day is the open one
  const [y, m] = date.split('-').map(Number)
  const { year, month } = turned?.on === date ? turned : { year: y, month: m }
  const days = useMemo(() => buildMonthGrid(year, month).flat(), [year, month])
  const turn = (by) => setTurned({ on: date, ...monthOffset(year, month, by) })
  const today = todayET()

  return (
    <div>
      <div className={styles.head}>
        <button type="button" className={styles.turn} onClick={() => turn(-1)} aria-label="Previous month" title="Previous month">
          <UIcon name="chevronLeft" size={14} gold={false} />
        </button>
        <span className={styles.name} aria-live="polite">{monthLabel(year, month)}</span>
        <button type="button" className={styles.turn} onClick={() => turn(1)} aria-label="Next month" title="Next month">
          <UIcon name="chevronRight" size={14} gold={false} />
        </button>
      </div>
      <div className={styles.days}>
        {dowLabels().map((d) => <span key={d} className={styles.dow} aria-hidden="true">{d[0]}</span>)}
        {days.map((cell, i) => (cell ? (
          <button
            key={cell.date}
            type="button"
            className={styles.day}
            data-today={cell.date === today ? '' : undefined}
            aria-current={cell.date === date ? 'page' : undefined}
            aria-label={`${dayInWords(cell.date, { year: true })}${cell.date === today ? ', today' : ''}`}
            onClick={() => { if (cell.date !== date) onDay(cell.date) }}
          >
            <span>{cell.day}</span>
          </button>
        ) : <span key={`b-${i}`} />))}
      </div>
    </div>
  )
}
