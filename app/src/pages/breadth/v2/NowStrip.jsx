import { LABEL_MAP } from '../chartMetrics'
import { nowReading, PLAIN_NAME, headlineValue } from './questions'
import styles from './LabRail.module.css'

/**
 * ⭐ THE "NOW" HEADLINE (owner 2026-12-02: "every chart answers something in words"). Above the chart: the view's
 * question (when it is one), then the lead series' latest reading in plain words and where it ranks against every
 * session loaded, with a 0–100 bar marking it. Says nothing it cannot back: fewer than 20 readings → no headline.
 */
const monthYear = iso => {
  const d = new Date(`${iso}T12:00:00Z`)
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' })
}

export default function NowStrip({ question = null, seriesKey, values, dates = null }) {
  // the first date this series has a reading for: "since Jan 2008"
  const firstAt = (values ?? []).findIndex(v => typeof v === 'number' && Number.isFinite(v))
  const since = firstAt >= 0 && dates?.[firstAt] ? monthYear(dates[firstAt]) : null
  const r = nowReading(values, { since })
  if (!seriesKey || !r) return null
  const name = PLAIN_NAME[seriesKey] ?? LABEL_MAP[seriesKey] ?? seriesKey
  return (
    <div className={styles.now} data-testid="v2-now" data-side={r.side}>
      <div className={styles.nowText}>
        {question && <span className={styles.nowQuestion} data-testid="v2-now-question">{question}</span>}
        <span className={styles.nowLine}>
          {name}: <b>{headlineValue(seriesKey, r.value)}</b>, {r.text}.
        </span>
      </div>
      <div className={styles.nowBar} role="img" aria-label={`Higher than ${r.pct}% of the sessions loaded`}>
        <span className={styles.nowTrack} />
        <span className={styles.nowMark} style={{ left: `${r.pct}%` }} />
        <span className={styles.nowEnds} aria-hidden="true"><span>Lowest</span><span>Highest</span></span>
      </div>
    </div>
  )
}
