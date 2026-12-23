/* Bar replay's start door on the phone chart (ROUND-3 #7, lane CH): the desktop's Replay dialog (pages/charts/
 * ReplayPanel.jsx) as a bottom sheet. Pick the day to replay to (a few one-tap starting points, or any date), and the
 * chart hides every bar after it; the replay step bar (‹ ▶ › speed, the day, ✕) then takes over on the chart, the
 * same bar the desktop shows. The timeframe stays the chart's own (the strip's timeframe door changes it).
 */
import { useState } from 'react'
import Sheet from '../../../components/mobile/Sheet'
import haptics from '../../../components/mobile/haptics'
import styles from './MobileCharts.module.css'
import rs from './MobileReplaySheet.module.css'

const pad = (n) => String(n).padStart(2, '0')
const isoOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
/** The ISO day `months` months before `now` (the calendar's own month arithmetic). */
export function monthsAgoIso(months, now = new Date()) {
  // clamp to the target month's last day: Mar 31 less one month is Feb 28/29, never Mar 3
  const last = new Date(now.getFullYear(), now.getMonth() - months + 1, 0).getDate()
  return isoOf(new Date(now.getFullYear(), now.getMonth() - months, Math.min(now.getDate(), last)))
}
export const QUICK_STARTS = [[1, '1 month ago'], [3, '3 months ago'], [6, '6 months ago'], [12, '1 year ago']]

export default function MobileReplaySheet({ open, onClose, active = false, cutoff = null, onStart, onExit, className = '' }) {
  return (
    <Sheet open={open} onClose={onClose} variant="bottom-sheet" title="Bar replay" ariaLabel="Bar replay" className={className}>
      <ReplayBody active={active} cutoff={cutoff} onStart={onStart} onExit={onExit} onClose={onClose} />
    </Sheet>
  )
}

function ReplayBody({ active, cutoff, onStart, onExit, onClose }) {
  const [date, setDate] = useState(cutoff || '')
  const today = isoOf(new Date())
  const start = (iso) => {
    if (!iso) return
    haptics.tap()
    onStart?.(iso)
    onClose?.()
  }
  return (
    <div className={styles.sheetList}>
      <div className={styles.sectionLabel}>Replay from</div>
      <div className={rs.quick}>
        {QUICK_STARTS.map(([m, label]) => (
          <button key={m} type="button" className={rs.chip} onClick={() => start(monthsAgoIso(m))}>{label}</button>
        ))}
      </div>
      <div className={rs.dateRow}>
        <input type="date" className={rs.date} aria-label="Replay to" value={date} min="1990-01-01" max={today}
          onChange={(e) => setDate(e.target.value)} />
        <button type="button" className={rs.go} disabled={!date} onClick={() => start(date)}>
          {active ? 'Update' : 'Start replay'}
        </button>
      </div>
      <div className={rs.hint}>
        Hides every bar after this day. Step one candle at a time or press play; ✕ on the replay bar ends it.
      </div>
      {active && (
        <button type="button" className={styles.row} onClick={() => { haptics.tap(); onExit?.(); onClose?.() }}>
          <span className={styles.rowLabel}>Exit replay</span>
        </button>
      )}
    </div>
  )
}
