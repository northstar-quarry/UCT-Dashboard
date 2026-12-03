import { _url } from '../../utils/prefetchBars'
// app/src/pages/positioning/positioningFormat.js — pure helpers for the Positioning tab.
import { fmtMonthDay, fmtCompact } from '../cot/cotFormat'

export const SUB_TABS = [
  { key: 'overview', label: 'Overview' },
  { key: 'cot', label: 'COT' },
  { key: 'sentiment', label: 'Sentiment' },
  { key: 'volatility', label: 'Volatility' },
]

const KEYS = new Set(SUB_TABS.map(t => t.key))

/** The `?pos=` value, or 'overview' for anything absent or unknown. */
export function subTabOf(raw) {
  const v = String(raw || '').toLowerCase()
  return KEYS.has(v) ? v : 'overview'
}

export const RANGES = [
  { key: '1y', label: '1Y' },
  { key: '5y', label: '5Y' },
  { key: 'max', label: 'Max' },
]

/** "Nov 27", or "Jun 17, 2025" when the reading is not from `today`'s year. */
export function fmtReadingDate(iso, today = new Date()) {
  if (!iso) return ''
  const md = fmtMonthDay(iso)
  const y = String(iso).slice(0, 4)
  return y === String(today.getUTCFullYear()) ? md : `${md}, ${y}`
}

/** Calendar days between an ISO day and `today` (UTC days). */
export function ageDays(iso, today = new Date()) {
  if (!iso) return null
  const d = Date.parse(`${String(iso).slice(0, 10)}T00:00:00Z`)
  if (!Number.isFinite(d)) return null
  const t = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate())
  return Math.round((t - d) / 86400000)
}

/** A gauge's reading in its own units. */
export function fmtGaugeValue(g) {
  const v = g?.value
  if (v == null || !Number.isFinite(v)) return '—'
  switch (g.key) {
    case 'aaii_spread': return `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)} pts`
    case 'naaim': return v.toFixed(1)
    case 'cnn_fear_greed': return v.toFixed(0)
    case 'cboe_putcall': return v.toFixed(2)
    case 'vix_term': return v.toFixed(2)
    case 'skew': return v.toFixed(1)
    default:
      if (g.kind === 'cot_index') return `${v < 0 ? '−' : ''}${fmtCompact(Math.abs(v))} net`
      return v.toFixed(2)
  }
}

/** "85th percentile" / "COT index 85". */
export function fmtGaugeRank(g) {
  if (g?.percentile == null) return ''
  const n = Math.round(g.percentile)
  if (g.kind === 'cot_index') return `COT index ${n}`
  const s = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th')
  return `${n}${s} percentile`
}

export const LEAN_LABEL = {
  'extreme fear': 'Extreme fear',
  fear: 'Fear',
  neutral: 'Neutral',
  greed: 'Greed',
  'extreme greed': 'Extreme greed',
  unknown: '—',
}

/** ISO day of a bar's `t` (ISO string or unix seconds). */
export function barDay(t) {
  if (typeof t === 'number') return new Date(t * 1000).toISOString().slice(0, 10)
  return String(t || '').slice(0, 10)
}

/** For each label day, the last close dated on or before it (null before the first). */
export function alignAsOf(labels, bars) {
  const pts = (bars || [])
    .map(b => ({ d: barDay(b.t), c: Number(b.c) }))
    .filter(p => p.d && Number.isFinite(p.c))
    .sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0))
  const out = new Array(labels.length).fill(null)
  let j = -1
  for (let i = 0; i < labels.length; i++) {
    while (j + 1 < pts.length && pts[j + 1].d <= labels[i]) j++
    out[i] = j >= 0 ? pts[j].c : null
  }
  return out
}

/** Every date any of the series has, ascending, thinned to at most `maxN` (the last kept). */
export function unionDates(seriesList, maxN = 1600) {
  const set = new Set()
  for (const s of seriesList) for (const p of s?.points || []) set.add(p.t)
  const all = [...set].sort()
  if (all.length <= maxN) return all
  const step = Math.ceil(all.length / maxN)
  const out = []
  for (let i = all.length - 1; i >= 0; i -= step) out.push(all[i])
  return out.reverse()
}

/** One series' values on `labels`: the exact day, else the last reading on or before
 *  it when that reading is at most `carryDays` old (weekly surveys on a daily axis). */
export function valuesOn(labels, points, carryDays = 0) {
  const out = new Array(labels.length).fill(null)
  const pts = points || []
  let j = -1
  for (let i = 0; i < labels.length; i++) {
    while (j + 1 < pts.length && pts[j + 1].t <= labels[i]) j++
    if (j < 0) continue
    const p = pts[j]
    if (p.t === labels[i]) out[i] = p.v
    else if (carryDays > 0 && ageBetween(p.t, labels[i]) <= carryDays) out[i] = p.v
  }
  return out
}

function ageBetween(a, b) {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000)
}

/** The SPY bars request for a range: daily for 1Y, weekly beyond. Built by the one bars-URL
 *  owner (prefetchBars._url, non-warm) so it shares the chart's cache key; its 600-bar default is
 *  ~11 years weekly, which is what the price overlay needs. */
export function priceUrlFor(range) {
  return _url('SPY', range === '1y' ? 'D' : 'W', false)
}
