/**
 * Pure formatting + key helpers for the Analogues tab. No React here, so the
 * numbers the tab prints are testable without rendering it.
 */
import { analoguesKey } from '../views/breadthEndpoints'

export const HORIZONS = [
  { key: 'fwd_5d', label: '5D', sessions: 5 },
  { key: 'fwd_10d', label: '10D', sessions: 10 },
  { key: 'fwd_20d', label: '20D', sessions: 20 },
  { key: 'fwd_60d', label: '60D', sessions: 60 },
]

export const SUMMARY_TOP_N = 10
export const EVENT_STUDIES_KEY = '/api/breadth-monitor/event-studies'

/**
 * ⭐ The close-basis key IS the Analogue Deck's own key at 10 matches, so the two
 * share one SWR cache entry. The live key only adds `&date=live`.
 */
export function analoguesTabKey(isLive) {
  const base = analoguesKey(SUMMARY_TOP_N)
  return isLive ? `${base}&date=live` : base
}

const isNum = (v) => v != null && v !== '' && Number.isFinite(Number(v))

/** Signed percent: +1.23% / −0.40% / — */
export function fmtSigned(v, digits = 1) {
  if (!isNum(v)) return '—'
  const n = Number(v)
  const s = Math.abs(n).toFixed(digits)
  if (Number(s) === 0) return `${(0).toFixed(digits)}%`
  return `${n > 0 ? '+' : '−'}${s}%`
}

/** A 0..1 share as a whole percent: 0.65 → 65% */
export function fmtShare(v) {
  if (!isNum(v)) return '—'
  return `${Math.round(Number(v) * 100)}%`
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** 2008-01-02 → Jan 2, 2008 (parsed by hand: no timezone shifts). */
export function fmtDate(iso) {
  if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return iso ?? '—'
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number)
  return `${MONTHS[m - 1]} ${d}, ${y}`
}

export const yearOf = (iso) => (typeof iso === 'string' ? iso.slice(0, 4) : '')

/** Signed tone for a forward return. */
export const toneOf = (v) => (!isNum(v) ? 'flat' : Number(v) > 0 ? 'up' : Number(v) < 0 ? 'down' : 'flat')

// The then-vs-now rows, in reading order. Keys the response does not carry are skipped.
export const METRIC_LABELS = [
  ['pct_above_10sma', '% above 10-day MA'],
  ['pct_above_20sma', '% above 20-day MA'],
  ['pct_above_50sma', '% above 50-day MA'],
  ['pct_above_200sma', '% above 200-day MA'],
  ['ratio_5day', '5-day up/down ratio'],
  ['ratio_10day', '10-day up/down ratio'],
  ['hi_ratio', '% at 52-week highs'],
  ['lo_ratio', '% at 52-week lows'],
  ['new_52w_highs', '52-week highs'],
  ['new_52w_lows', '52-week lows'],
  ['mcclellan_osc', 'McClellan'],
  ['vix', 'VIX'],
  ['cboe_putcall', 'CBOE put/call'],
  ['aaii_spread', 'AAII bull-bear spread'],
  ['cnn_fear_greed', 'CNN Fear & Greed'],
  ['breadth_score', 'Health score'],
  ['uct_exposure', 'UCT exposure'],
  ['sp500_close', 'S&P 500'],
]

const DECIMALS = { ratio_5day: 2, ratio_10day: 2, cboe_putcall: 2, vix: 1, hi_ratio: 1, lo_ratio: 1, mcclellan_osc: 1, aaii_spread: 1 }

export function fmtMetric(key, v) {
  if (!isNum(v)) return '—'
  const n = Number(v)
  const d = DECIMALS[key] ?? (key.startsWith('pct_above') ? 1 : 0)
  return n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })
}

/** "{k} of the {n} closest days were higher {N} sessions later" (null when nothing to say). */
export function headlineFor(summary, horizon) {
  const h = summary?.horizons?.[horizon.key]
  if (!h || !h.n) return null
  return `${h.higher} of the ${h.n} closest days were higher ${horizon.sessions} sessions later`
}
