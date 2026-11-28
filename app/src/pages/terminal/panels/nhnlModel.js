// NHNL's pure half (2026-11-28): the count of new 52-week highs and new 52-week lows through one session. No React.
//
// GET /api/breadth-monitor/session-path/{YYYY-MM-DD} (api/routers/breadth_monitor.py, paid: 402 without a plan,
// 401 signed out): the session's intraday samples straight from the breadth store (api/services/breadth_intraday.py,
// written about once a minute by the web pod's scheduler while the session is live, kept 7 days), thinned to 60
// points that always keep the first and the newest. `{ ok, date, path: { metric: [[epoch_s, value], ...] }, open }`;
// a day with no samples is `ok: false`, not an error. The counts are the Breadth Monitor's live counts over the stocks
// UCT tracks (its `uct` universe), PROVISIONAL during the session: the finalized count is the collector's after the close.
//
// ⛔ The brief named `/api/breadth-monitor/nhnl-intraday`: that route is the PUSH_SECRET operator door of the
// intraday-basis series job (status, sweep start), not a member read, and it holds one row per SESSION, not samples
// through the day. This panel reads the member route above.
//
// Which session: today in New York first, then each weekday before it, the first that has samples (a weekend, a
// holiday or the time before the first sample of the day falls back to the last session held, and says so).
// ⛔ A MISSING SAMPLE IS A GAP, NEVER 0, and lows that are not in the answer are said, never drawn flat.
import { dayWords, lineChart } from './seriesLineModel'

export const NHNL_CODE = 'NHNL'
export const NHNL_WHAT = 'New highs and lows through the session'
export const NHNL_SOURCE = "UCT Breadth Monitor (live new 52-week highs and lows over the stocks UCT tracks)"
export const NHNL_LOOKBACK = 5
export const NHNL_POLL_MS = 60 * 1000
export const HIGHS = 'new_52w_highs'
export const LOWS = 'new_52w_lows'

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const fin = (v) => typeof v === 'number' && Number.isFinite(v)
const isDay = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s)

export const nhnlUrl = (day) => (isDay(day) ? `/api/breadth-monitor/session-path/${day}` : null)

/** Today and the weekdays before it, newest first (`n` days in all). Holidays are found by asking. */
export function candidateDays(today, n = NHNL_LOOKBACK) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(today || ''))
  if (!m) return []
  const out = []
  let t = Date.UTC(+m[1], +m[2] - 1, +m[3])
  while (out.length < n) {
    const wd = new Date(t).getUTCDay()
    if (wd !== 0 && wd !== 6) out.push(new Date(t).toISOString().slice(0, 10))
    t -= 86400000
  }
  return out
}

/** One metric's samples: [{ x: epoch_s, v }], oldest first. */
export function samplesOf(path, key) {
  const raw = isObj(path) && Array.isArray(path[key]) ? path[key] : []
  return raw.filter((p) => Array.isArray(p) && fin(p[0]) && (fin(p[1]) || p[1] === null))
    .map(([x, v]) => ({ x, v })).sort((a, b) => a.x - b.x)
}

/** Whether a session-path answer holds a count to draw. */
export const hasCounts = (body) => isObj(body) && body.ok === true && (samplesOf(body.path, HIGHS).length > 0 || samplesOf(body.path, LOWS).length > 0)

/** An epoch second as New York clock time: '9:31 AM'. */
export function etClock(s) {
  if (!fin(s)) return ''
  return new Date(s * 1000).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' })
}

const lastValued = (pts) => [...pts].reverse().find((p) => fin(p.v)) || null
const firstValued = (pts) => pts.find((p) => fin(p.v)) || null
const signed = (n) => (n > 0 ? `+${n}` : String(n))

/**
 * The session answer -> what the panel draws:
 *   { state: 'ok', day, today, highs, lows, net, chart, words, fromText, toText, rangeText, lowsMissing, asOf }
 *   { state: 'bad_shape' } for an answer that is not the route's.
 * `highs` / `lows`: { now, open, peak, peakAt } (null when the metric has no value).
 */
export function nhnlRead(body, { today = null } = {}) {
  if (!isObj(body) || typeof body.ok !== 'boolean' || !isObj(body.path)) return { state: 'bad_shape' }
  const hs = samplesOf(body.path, HIGHS)
  const ls = samplesOf(body.path, LOWS)
  const sum = (pts) => {
    const now = lastValued(pts)
    const first = firstValued(pts)
    if (!now) return null
    let peak = now
    for (const p of pts) if (fin(p.v) && p.v > peak.v) peak = p
    return { now: now.v, at: now.x, open: first.v, peak: peak.v, peakAt: peak.x }
  }
  const highs = sum(hs)
  const lows = sum(ls)
  const net = highs && lows ? highs.now - lows.now : null
  const chart = lineChart([{ key: 'highs', points: hs }, { key: 'lows', points: ls }], { withZero: true })
  const asAt = Math.max(highs?.at || 0, lows?.at || 0) || null
  const words = [
    highs ? `New highs ${highs.now} at ${etClock(highs.at)} ET (${highs.open} at the first sample, peak ${highs.peak} at ${etClock(highs.peakAt)})` : 'New highs: no value',
    lows ? `new lows ${lows.now} (${lows.open} at the first sample, peak ${lows.peak} at ${etClock(lows.peakAt)})` : 'new lows: not in this answer',
  ].join('; ') + '.'
  const xs = [...hs, ...ls].map((p) => p.x)
  return {
    state: 'ok',
    day: isDay(body.date) ? body.date : null,
    today: isDay(body.date) && body.date === today,
    highs,
    lows,
    net,
    netText: net == null ? null : signed(net),
    chart,
    words,
    fromText: xs.length ? `${etClock(Math.min(...xs))} ET` : '',
    toText: xs.length ? `${etClock(Math.max(...xs))} ET` : '',
    rangeText: chart ? `${Math.round(chart.min)} to ${Math.round(chart.max)} names` : '',
    lowsMissing: ls.length === 0,
    samples: Math.max(hs.length, ls.length),
    asOf: asAt,
    dayText: isDay(body.date) ? dayWords(body.date) : '',
  }
}

/** Plain words for a failed read. */
export function nhnlFailure(err) {
  const status = err?.status
  if (status === 401) return { state: 'signed_out', kind: 'error', retry: true, title: 'You are signed out, so the session counts cannot be read. Sign in again.' }
  if (status === 402 || status === 403) return { state: 'plan', kind: 'locked', retry: false, title: 'The session counts need a paid plan.' }
  if (status === 404) return { state: 'off', kind: 'locked', retry: false, title: 'The session counts are not switched on for this server yet.' }
  if (status === 503) return { state: 'unavailable', kind: 'error', retry: true, title: 'The breadth store could not be read just now.' }
  if (err?.timedOut) return { state: 'timeout', kind: 'error', retry: true, title: 'The session counts did not answer within 30 seconds.' }
  return { state: 'error', kind: 'error', retry: true, title: 'The session counts could not be read just now.' }
}

/**
 * Walk the candidate days' reads (newest first, each `{ body, error, loading }`): the first day with counts wins.
 * `{ state: 'loading' }` while the walk waits on a read, `{ state: 'failed', error, at }` when a read failed
 * before any day answered with counts, `{ state: 'none' }` when every day answered with no samples, else
 * `{ state: 'found', at, body }`. `ask(i)` says whether read i may go out (every read before it said "no samples").
 */
export function walkDays(reads) {
  for (let i = 0; i < reads.length; i += 1) {
    const r = reads[i]
    if (!r || r.loading) return { state: 'loading', at: i }
    if (!r.body) return { state: 'failed', error: r.error, at: i }
    if (hasCounts(r.body)) return { state: 'found', at: i, body: r.body }
    if (!isObj(r.body) || typeof r.body.ok !== 'boolean') return { state: 'failed', error: null, at: i }
  }
  return { state: 'none' }
}
