import { useMemo, useState } from 'react'
import UIcon from '../../../components/ui/UIcon'
import { CalendarPopover } from './ChartDateNav'
import { fmtDay } from './scanLibrary'
import styles from './AsOfPicker.module.css'

// "As of" — check the open scan on a past date (owner 11-28). A soft button in the scan's header shows
// the day the list is from ("Today", or "Nov 27, 2024"); it opens THE CHART'S OWN calendar (owner:
// "similar to what the chart widget has") — type a date, or pick a day, with the year list beside it —
// with one line saying what the feature does, and "Back to today". A weekend or holiday is pickable:
// the server answers with the trading day before and the list says so.

const isoFromUtcMs = (ms) => new Date(ms).toISOString().slice(0, 10)
const utcMsFromIso = (iso) => { const [y, m, d] = String(iso).split('-').map(Number); return Date.UTC(y, m - 1, d) }

export default function AsOfPicker({ value = null, onChange, earliest = '2006-01-03', disabledReason = null }) {
  const [anchor, setAnchor] = useState(null)
  const minMs = useMemo(() => utcMsFromIso(earliest), [earliest])
  const maxMs = useMemo(() => { const d = new Date(); return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - 86400000 }, [])
  const years = useMemo(() => {
    const out = []
    for (let y = new Date(maxMs).getUTCFullYear(); y >= new Date(minMs).getUTCFullYear(); y--) out.push(y)
    return out
  }, [minMs, maxMs])
  const pick = (iso) => { setAnchor(null); onChange?.(iso) }
  const pickMs = (ms) => {
    if (!Number.isFinite(ms)) return
    pick(isoFromUtcMs(Math.max(minMs, Math.min(maxMs, ms))))
  }

  return (
    <>
      <button type="button" className={`${styles.btn}${value ? ' ' + styles.btnPast : ''} charts-no-drag`}
        onClick={(e) => { if (!disabledReason) setAnchor(anchor ? null : e.currentTarget.getBoundingClientRect()) }}
        aria-haspopup="dialog"
        aria-label={value ? `Showing ${fmtDay(value)}. Change the date` : 'Check this scan on a past date'}
        title={disabledReason || (value ? 'Showing a past date. Change it, or go back to today' : 'Check this scan on a past date')}
        disabled={!!disabledReason} data-guide="scanner.asOf">
        <UIcon name="calendar" size={12} gold={false} />
        <span>{value ? fmtDay(value) : 'Today'}</span>
        <UIcon name="chevronDown" size={10} gold={false} />
      </button>
      {anchor && (
        <CalendarPopover
          anchor={anchor}
          seedMs={value ? utcMsFromIso(value) : maxMs}
          minMs={minMs}
          maxMs={maxMs}
          years={years}
          loadingYears={false}
          yearNavigates
          onPickDate={pickMs}
          onPickYear={() => {}}
          onClose={() => setAnchor(null)}
          intro={<><b>Check this scan on a past date.</b> Pick any day and see exactly which stocks met its criteria at that day's close, and how they did after.</>}
          footer={(
            <>
              <span className={styles.hint}>Weekends and holidays show the trading day before.</span>
              {value && <button type="button" className={styles.todayBtn} onClick={() => pick(null)}>Back to today</button>}
            </>
          )}
        />
      )}
    </>
  )
}
