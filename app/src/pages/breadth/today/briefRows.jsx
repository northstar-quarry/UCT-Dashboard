import styles from './TodayBrief.module.css'
import { PANEL_BY_ID } from './intradayPanels'

export const sentenceCase = s => {
  const t = String(s ?? '').trim()
  return t ? t[0].toUpperCase() + t.slice(1).toLowerCase() : t
}
const one = v => (Math.round(v * 10) / 10).toFixed(1)
const signed1 = v => `${v > 0 ? '+' : v < 0 ? '−' : ''}${one(Math.abs(v))}`
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`

/** Below this a leadership spread is noise, read as flat (owner 2026-12-01: it flipped narrowing ↔ broadening on ±0.002). */
export const LEADERSHIP_FLAT = 0.005

/**
 * Pure: the brief's rows from the composed read. Each is { key, label, body } with ONE bolded figure. Rows with nothing
 * solid to say are left out (a flat leadership spread, a missing analogue set).
 */
export function briefRows(read, { todayDate = null, onSeeSignals = null } = {}) {
  const by = Object.fromEntries(read.clauses.map(c => [c.key, c]))
  const rows = []
  const dv = by.divergence?.data
  if (dv) {
    rows.push({
      key: 'divergence', label: 'Price vs breadth',
      body: dv.state === 'in-step' ? <>In step over the last <b>{dv.sessions}</b> sessions</>
        : dv.state === 'price-leads' ? <>Price is leading, breadth not confirming, for <b>{plural(dv.sessions, 'session')}</b></>
          : <>Breadth is leading price for <b>{plural(dv.sessions, 'session')}</b></>,
    })
  }
  const ro = by.rotation?.data
  if (ro && Math.abs(ro.delta) >= LEADERSHIP_FLAT) {
    rows.push({
      key: 'rotation', label: 'Leadership',
      body: <>{ro.label}: <b>{sentenceCase(ro.word)}</b> over {ro.measured} sessions</>,
    })
  }
  const an = by.analogues?.data
  if (an) {
    rows.push({
      key: 'analogues', label: 'History',
      body: <>In <b>{an.higher} of {an.n}</b> similar setups the S&amp;P 500 was higher {an.horizon} later
        (median {signed1(an.median)}%){an.referenceDate && todayDate && an.referenceDate !== todayDate
          ? <span className={styles.note}> · matched to the last close</span> : null}</>,
    })
  }
  const pc = by.percentile?.data
  if (pc) {
    const low = pc.pct < 50
    const share = low ? Math.max(1, pc.pct) : Math.max(1, 100 - pc.pct)
    rows.push({
      key: 'percentile', label: 'Stands out',
      // the chart's plain name ("% above 50-day"), never the monitor's column code (">50 SMA", owner 2026-12-01)
      body: <>{PANEL_BY_ID[pc.key]?.label ?? pc.label} is in the <b>{low ? 'bottom' : 'top'} {share}%</b> of the last {pc.n} sessions</>,
    })
  }
  const ev = by.events?.data
  if (ev) {
    rows.push({
      key: 'events', label: 'Signals',
      body: ev.fired.length ? (
        <><b>{ev.fired.join(', ')}</b> fired today
          {onSeeSignals && <button type="button" className={styles.link} onClick={onSeeSignals}>See signals</button>}</>
      ) : ev.past ? <>None today · last was {ev.past.label}, {plural(ev.past.sessionsAgo, 'session')} ago</>
        : <>None in the last {ev.window} sessions</>,
    })
  }
  return rows
}

/** The lead sentence: where participation stands and where it went. `liveNow` (the card's own live reading) wins. */
export function leadOf(regime, liveNow) {
  if (!regime?.data) return null
  const { label, levelKey, now, mom, roc } = regime.data
  const cur = Number.isFinite(liveNow) ? liveNow : now
  const move = mom + (cur - now)   // same start point, today's live end point
  const dir = Math.abs(move) < 0.05 ? 'unchanged' : `${move > 0 ? 'up' : 'down'} ${one(Math.abs(move))} points`
  const what = levelKey === 'pct_above_50sma'
    ? <>stocks above their 50-day average: <b>{one(cur)}%</b></>
    : <>{label}: <b>{one(cur)}</b></>
  return <>Share of {what}, {dir} over the last {roc} sessions.</>
}

