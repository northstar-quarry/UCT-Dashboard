// A bar's time, read two ways: as a member reads it, and as the server keeps it. One reading each, shared by the
// Pine inspector (`InspectBar.jsx`), bar comments, and the JavaScript look (`jsInspection.js`, `ScriptInspect.jsx`).

/** A bar's time as a member reads it: a date, and the clock time when the bars are intraday. */
export function barWhen(bar, intraday = false) {
  // the chart's bars carry `t`: a session date ("2026-11-17") on daily bars and above, a clock
  // time (seconds or milliseconds, or an ISO string) on intraday ones; `time` is the series' own
  // spelling of the same thing
  const raw = bar ? (bar.t !== undefined && bar.t !== null ? bar.t : bar.time) : null
  if (raw === null || raw === undefined || raw === '') return ''
  let d
  if (typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw)) d = new Date(`${raw}T00:00:00Z`)
  else if (typeof raw === 'string' && Number.isNaN(Number(raw))) d = new Date(raw)
  else {
    const n = Number(raw)
    if (!Number.isFinite(n)) return ''
    d = new Date(n < 1e11 ? n * 1000 : n)
  }
  if (Number.isNaN(d.getTime())) return ''
  const date = d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
  if (!intraday) return date
  return `${date}, ${d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' })}`
}

const INTRADAY = new Set(['1', '5', '15', '30', '60'])
/** Whether a chart timeframe's bars carry a clock time (the minute charts). */
export const isIntraday = (tf) => INTRADAY.has(String(tf))

/** A bar's time as the server keeps it: the session date on daily bars and above (`2026-11-20`), else whole epoch
 *  seconds or milliseconds as the bar carries them (an ISO time is read as seconds). Null when the bar has none. */
export function barTimeOf(bar) {
  if (!bar) return null
  const raw = bar.t !== undefined && bar.t !== null ? bar.t : bar.time
  if (raw === undefined || raw === null || raw === '') return null
  if (typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw
  const n = typeof raw === 'number' ? raw : (/^\d+(\.\d+)?$/.test(String(raw)) ? Number(raw) : Date.parse(String(raw)) / 1000)
  return Number.isFinite(n) && n > 0 ? String(Math.floor(n)) : null
}
