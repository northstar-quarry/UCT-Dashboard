// app/src/pages/positioning/positioningComposite.js — pure math for the Positioning Overview:
//   • the sentiment composite: the mean of every reading's fear(0) → greed(100) position,
//     now (from the overview's gauges) and as a weekly history (rebuilt here from the series)
//   • zone counts and the composite's plain-words lean
//   • the "what followed" table: S&P 500 returns after each composite zone
//   • sparkline helpers (trailing year + the reading's typical 3-year band)
//   • the COT heatmap: tier of a COT index, sector grouping, sort orders
// Definitions match api/services/positioning_service.py (percentile_rank, trailing 3 years,
// direction flip, COT min-max index over 156 reports) so history and "now" agree.
import { alignAsOf } from './positioningFormat'

export const WINDOW_YEARS = 3
export const COT_WEEKS = 156

const DAY_MS = 86400000
const msOf = iso => Date.parse(`${String(iso).slice(0, 10)}T00:00:00Z`)
const isoOf = ms => new Date(ms).toISOString().slice(0, 10)

/** `iso` moved back `years` calendar years (the backend's _years_before). */
export function yearsBefore(iso, years) {
  return `${Number(String(iso).slice(0, 4)) - years}${String(iso).slice(4, 10)}`
}

/** Percentile rank of x among `values` (x ranked against the OTHER values, ties split). */
export function percentileRank(values, x) {
  if (x == null || !values || values.length < 2) return null
  let less = 0
  let equal = 0
  for (const v of values) {
    if (v < x) less++
    else if (v === x) equal++
  }
  const others = values.length - (equal > 0 ? 1 : 0)
  if (others <= 0) return null
  return ((less + 0.5 * (equal > 0 ? equal - 1 : 0)) / others) * 100
}

/** Min-max position of the last value inside `vals` (0..100), 50 when flat. */
export function cotIndex(vals) {
  if (!vals || vals.length < 2) return null
  let lo = Infinity
  let hi = -Infinity
  for (const v of vals) { if (v < lo) lo = v; if (v > hi) hi = v }
  return hi === lo ? 50 : ((vals[vals.length - 1] - lo) / (hi - lo)) * 100
}

/** Weekly dates ending on `lastIso`, back to (not before) `firstIso`, ascending. */
export function weeklyGrid(lastIso, firstIso) {
  if (!lastIso || !firstIso) return []
  const out = []
  const stop = msOf(firstIso)
  for (let m = msOf(lastIso); m >= stop; m -= 7 * DAY_MS) out.push(isoOf(m))
  return out.reverse()
}

/**
 * A reading's fear → greed position on each grid date: the latest point on or before the
 * date (null when none, or older than `staleDays`), ranked against the points of the
 * `years` before it; a falling-is-greed reading (direction -1) is flipped. Needs at least
 * `minYears` of history behind the point.
 */
export function readingPositions(points, direction, grid, { years = WINDOW_YEARS, staleDays = 21, minYears = 1 } = {}) {
  const pts = (points || []).filter(p => p && p.t && Number.isFinite(p.v))
  const out = new Array(grid.length).fill(null)
  if (pts.length < 2) return out
  const first = pts[0].t
  let j = -1
  let lo = 0
  for (let i = 0; i < grid.length; i++) {
    while (j + 1 < pts.length && pts[j + 1].t <= grid[i]) j++
    if (j < 0) continue
    const cur = pts[j]
    if ((msOf(grid[i]) - msOf(cur.t)) / DAY_MS > staleDays) continue
    if (first > yearsBefore(cur.t, minYears)) continue
    const floor = yearsBefore(cur.t, years)
    while (lo < j && pts[lo].t <= floor) lo++
    const vals = []
    for (let k = lo; k <= j; k++) vals.push(pts[k].v)
    const pct = percentileRank(vals, cur.v)
    if (pct == null) continue
    out[i] = direction < 0 ? 100 - pct : pct
  }
  return out
}

/** The COT 3-year index of `field` on each grid date (latest report on or before it). */
export function cotPositions(rows, field, grid, { weeks = COT_WEEKS, staleDays = 21, minWeeks = 52 } = {}) {
  const rs = (rows || []).filter(r => r && r.date && Number.isFinite(r[field]))
  const out = new Array(grid.length).fill(null)
  let j = -1
  for (let i = 0; i < grid.length; i++) {
    while (j + 1 < rs.length && rs[j + 1].date <= grid[i]) j++
    if (j < 0 || j + 1 < minWeeks) continue
    if ((msOf(grid[i]) - msOf(rs[j].date)) / DAY_MS > staleDays) continue
    const vals = []
    for (let k = Math.max(0, j - weeks + 1); k <= j; k++) vals.push(rs[k][field])
    out[i] = cotIndex(vals)
  }
  return out
}

/** Mean of the non-null positions on each date; null with fewer than `minCount` present. */
export function compositeSeries(positionLists, minCount = 1) {
  const n = positionLists.reduce((m, l) => Math.max(m, l.length), 0)
  const out = new Array(n).fill(null)
  for (let i = 0; i < n; i++) {
    let sum = 0
    let c = 0
    for (const l of positionLists) {
      const v = l[i]
      if (v != null && Number.isFinite(v)) { sum += v; c++ }
    }
    if (c >= minCount && c > 0) out[i] = sum / c
  }
  return out
}

/** Today's composite: the mean of the gauges' positions (null when none has one). */
export function compositeNow(gauges) {
  const ps = (gauges || []).map(g => g.position).filter(v => v != null && Number.isFinite(v))
  if (!ps.length) return null
  return ps.reduce((a, b) => a + b, 0) / ps.length
}

/** Composite zones (an average of percentiles hugs 50, so the cut-offs sit inside 10/90). */
export const ZONES = [
  { key: 'extreme fear', label: 'Extreme fear', max: 25 },
  { key: 'fear', label: 'Fear', max: 42 },
  { key: 'neutral', label: 'Neutral', max: 58 },
  { key: 'greed', label: 'Greed', max: 75 },
  { key: 'extreme greed', label: 'Extreme greed', max: Infinity },
]
export const FEAR_LINE = 25
export const GREED_LINE = 75

export function compositeZone(score) {
  if (score == null || !Number.isFinite(score)) return null
  return ZONES.find(z => score < z.max) || ZONES[ZONES.length - 1]
}

const PHRASE = {
  'extreme fear': 'deep in fear',
  fear: 'leaning fearful',
  neutral: 'balanced',
  greed: 'leaning greedy',
  'extreme greed': 'stretched toward greed',
}
/** "leaning fearful" etc. for the summary line. */
export function compositePhrase(score) {
  const z = compositeZone(score)
  return z ? PHRASE[z.key] : 'no reading'
}

/** How many gauges sit in the fear / greed zones (their own lean, 30 / 70 cut-offs). */
export function zoneCounts(gauges) {
  const out = { fear: 0, greed: 0, neutral: 0, total: 0 }
  for (const g of gauges || []) {
    if (g.position == null) continue
    out.total++
    if (g.lean === 'fear' || g.lean === 'extreme fear') out.fear++
    else if (g.lean === 'greed' || g.lean === 'extreme greed') out.greed++
    else out.neutral++
  }
  return out
}

/** "3 of 8 readings in the fear zone · 1 in greed". */
export function zoneSentence(c) {
  if (!c || !c.total) return 'No readings yet'
  const parts = []
  const lead = c.fear >= c.greed ? 'fear' : 'greed'
  const other = lead === 'fear' ? 'greed' : 'fear'
  parts.push(`${c[lead]} of ${c.total} readings in the ${lead} zone`)
  parts.push(`${c[other]} in ${other}`)
  return parts.join(' · ')
}

/** The gauge leaning hardest each way: { fear, greed } (null when none leans that way). */
export function extremesOf(gauges) {
  let fear = null
  let greed = null
  for (const g of gauges || []) {
    if (g.position == null) continue
    if (g.position < 50 && (!fear || g.position < fear.position)) fear = g
    if (g.position > 50 && (!greed || g.position > greed.position)) greed = g
  }
  return { fear, greed }
}

/** The value `weeksBack` points before the last non-null one (null when not there). */
export function changeOver(series, weeksBack) {
  let last = series.length - 1
  while (last >= 0 && series[last] == null) last--
  if (last < weeksBack) return null
  const a = series[last - weeksBack]
  return a == null ? null : series[last] - a
}

/**
 * S&P 500 returns after each composite zone. `grid` weekly dates, `composite` aligned to it,
 * `bars` weekly price bars. Returns one row per zone plus 'all':
 *   { key, label, n, avg: {h: pct}, up: {h: share of h-week returns above 0} }
 * Weekly samples overlap, so these describe the history, not independent odds.
 */
export function forwardReturns(grid, composite, bars, horizons = [4, 13]) {
  const px = alignAsOf(grid, bars || [])
  const rows = [...ZONES.map(z => ({ key: z.key, label: z.label })), { key: 'all', label: 'All weeks' }]
  const acc = Object.fromEntries(rows.map(r => [r.key, { n: 0, sum: {}, cnt: {}, up: {} }]))
  for (let i = 0; i < grid.length; i++) {
    const c = composite[i]
    if (c == null || px[i] == null) continue
    const z = compositeZone(c).key
    for (const key of [z, 'all']) {
      const a = acc[key]
      a.n++
      for (const h of horizons) {
        const j = i + h
        if (j >= grid.length || px[j] == null || !px[i]) continue
        const r = (px[j] / px[i] - 1) * 100
        a.sum[h] = (a.sum[h] || 0) + r
        a.cnt[h] = (a.cnt[h] || 0) + 1
        if (r > 0) a.up[h] = (a.up[h] || 0) + 1
      }
    }
  }
  return rows.map(r => {
    const a = acc[r.key]
    const avg = {}
    const up = {}
    for (const h of horizons) {
      avg[h] = a.cnt[h] ? a.sum[h] / a.cnt[h] : null
      up[h] = a.cnt[h] ? ((a.up[h] || 0) / a.cnt[h]) * 100 : null
    }
    return { ...r, n: a.n, samples: a.cnt, avg, up }
  })
}

// ── Sparklines ───────────────────────────────────────────────────────────────

/** The points of the trailing `years` (relative to the last point). */
export function trailingPoints(points, years = 1) {
  const pts = points || []
  if (!pts.length) return []
  const floor = yearsBefore(pts[pts.length - 1].t, years)
  return pts.filter(p => p.t > floor)
}

/** Value at quantile q (0..1) of an ASCENDING array, linear between ranks. */
export function quantile(sorted, q) {
  if (!sorted.length) return null
  const pos = (sorted.length - 1) * q
  const i = Math.floor(pos)
  const f = pos - i
  return i + 1 < sorted.length ? sorted[i] + f * (sorted[i + 1] - sorted[i]) : sorted[i]
}

/** The reading's typical range: its 10th..90th percentile over the trailing 3 years. */
export function typicalBand(points, { years = WINDOW_YEARS, lo = 0.1, hi = 0.9 } = {}) {
  const vals = trailingPoints(points, years).map(p => p.v).filter(Number.isFinite).sort((a, b) => a - b)
  if (vals.length < 5) return null
  return { lo: quantile(vals, lo), hi: quantile(vals, hi) }
}

/** A COT group's band: index 10..90 of its 156-report min-max range, as net contracts. */
export function cotBand(vals, { lo = 10, hi = 90 } = {}) {
  const v = (vals || []).filter(Number.isFinite)
  if (v.length < 5) return null
  const mn = Math.min(...v)
  const mx = Math.max(...v)
  return { lo: mn + (mx - mn) * (lo / 100), hi: mn + (mx - mn) * (hi / 100) }
}

/**
 * SVG geometry for a sparkline in a w×h box: `d` (the line path), `band` {y, h} and the last
 * point {x, y}. The y range covers the line and the band.
 */
export function sparkGeometry(values, band, w = 120, h = 28, pad = 2) {
  const v = (values || []).filter(Number.isFinite)
  if (v.length < 2) return null
  let mn = Math.min(...v)
  let mx = Math.max(...v)
  if (band) { mn = Math.min(mn, band.lo); mx = Math.max(mx, band.hi) }
  if (mx === mn) { mx += 1; mn -= 1 }
  const y = x => pad + (h - 2 * pad) * (1 - (x - mn) / (mx - mn))
  const step = (w - 2 * pad) / (v.length - 1)
  let d = ''
  v.forEach((x, i) => { d += `${i ? 'L' : 'M'}${(pad + i * step).toFixed(1)} ${y(x).toFixed(1)}` })
  const bandBox = band ? { y: y(band.hi), h: Math.max(1, y(band.lo) - y(band.hi)) } : null
  return { d, band: bandBox, last: { x: pad + (v.length - 1) * step, y: y(v[v.length - 1]) } }
}

// ── COT heatmap ──────────────────────────────────────────────────────────────

/** A COT index's tier: 'u3' (≥ 90) … 'mid' … 'd3' (≤ 10); null for no reading. */
export function cotTier(index) {
  if (index == null || !Number.isFinite(index)) return null
  if (index >= 90) return 'u3'
  if (index >= 75) return 'u2'
  if (index >= 60) return 'u1'
  if (index > 40) return 'mid'
  if (index > 25) return 'd1'
  if (index > 10) return 'd2'
  return 'd3'
}

/** How far a market's most extreme group sits from the middle (0..50). */
export function extremenessOf(m) {
  return (m.groups || []).reduce((best, g) => (g.index == null ? best : Math.max(best, Math.abs(g.index - 50))), 0)
}

/** The group that moved most since the last report: { key, label, change } or null. */
export function biggestMove(m) {
  let best = null
  for (const g of m.groups || []) {
    if (g.index == null || g.prev == null) continue
    const change = g.index - g.prev
    if (!best || Math.abs(change) > Math.abs(best.change)) best = { key: g.key, label: g.label, change }
  }
  return best
}

const sentence = s => (s ? s.charAt(0).toUpperCase() + s.slice(1).toLowerCase() : '')

/**
 * Markets grouped by the COT picker's sectors (`/api/cot/symbols` groups, minus the
 * "Most watched" shortlist); a market in no sector lands in "Other". Sector order follows
 * the picker; markets inside a sector keep the picker's order.
 */
export function groupBySector(markets, symbolGroups) {
  const bySym = new Map((markets || []).map(m => [m.symbol, m]))
  const used = new Set()
  const out = []
  for (const [grp, syms] of Object.entries(symbolGroups || {})) {
    if (/most watched/i.test(grp)) continue
    const ms = []
    for (const s of syms) {
      const m = bySym.get(s)
      if (m && !used.has(s)) { ms.push(m); used.add(s) }
    }
    if (ms.length) out.push({ sector: sentence(grp), markets: ms })
  }
  const rest = (markets || []).filter(m => !used.has(m.symbol))
  if (rest.length) out.push({ sector: 'Other', markets: rest })
  return out
}

/** Markets with any group at or beyond the thresholds, most extreme first. */
export function extremeMarkets(markets, hi = 90, lo = 10) {
  return (markets || [])
    .filter(m => (m.groups || []).some(g => g.index != null && (g.index >= hi || g.index <= lo)))
    .sort((a, b) => extremenessOf(b) - extremenessOf(a) || a.symbol.localeCompare(b.symbol))
}

/** Markets whose biggest group move since the last report is largest, top `n`. */
export function movedMarkets(markets, n = 24) {
  return (markets || [])
    .map(m => ({ m, mv: biggestMove(m) }))
    .filter(x => x.mv && x.mv.change !== 0)
    .sort((a, b) => Math.abs(b.mv.change) - Math.abs(a.mv.change) || a.m.symbol.localeCompare(b.m.symbol))
    .slice(0, n)
    .map(x => x.m)
}
