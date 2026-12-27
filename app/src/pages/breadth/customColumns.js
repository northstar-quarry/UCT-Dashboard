import { useEffect, useMemo, useState } from 'react'
import useSWR from 'swr'
import jsonFetcher from '../../utils/jsonFetcher'
import useCustomMetrics, { CUSTOM_URL } from './today/useCustomMetrics'

/**
 * Custom breadth metrics as Monitor columns (owner 2026-12-06): "if the user really wants to customize their market
 * monitor, they can add a custom breadth column … it updates live intraday every day going forward and fills in a
 * full daily history as far back as we can possibly go."
 *
 *   one column per member metric (key `custom:<id>`, family "Your columns")
 *   each session's value from GET /api/breadth-monitor/custom/daily (history rebuilt from the daily bars, else the
 *   recorded close), today's row from the 2-second tip
 *   shading by rarity in the column's OWN history, the same 25 / 10 / 3% tails as the built-in columns, the member's
 *   "good when" deciding which side is green
 */
export const CUSTOM_COL_GROUP = 'Your columns'
const PCTS = [25, 10, 3]
const EMPTY = Object.freeze([])

const signed = (v, d) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(d)}`
/** (owner 2026-12-09) a column whose answer is a NAME: the top / bottom theme, sector, industry or stock. */
export const isPick = measure => measure === 'top' || measure === 'bottom'
const OPS = { '>': (a, b) => a > b, '>=': (a, b) => a >= b, '<': (a, b) => a < b, '<=': (a, b) => a <= b }
/** A number as the member's `show` words (✓ / ✗, or their own words for ranges), or null to show the number.
 *  The same rule as the server's `breadth_custom.shown`. */
export function shownOf(show, v) {
  if (!show || v == null || !Number.isFinite(v)) return null
  if (show.check) {
    const [op, x] = show.check
    return OPS[op]?.(v, x) ? '✓' : '✗'
  }
  if (Array.isArray(show.bands)) {
    for (const [upper, words] of show.bands) if (v < upper) return words
    return show.else ?? null
  }
  return null
}
/** (owner 2026-12-09) a formula over the Monitor's columns on one session; `get(key)` = that column's value. Same
 *  rule as the server's `breadth_custom.formula_value` (÷ 0 or a missing column → null). */
export function formulaValue(expr, get) {
  if (!expr || typeof expr !== 'object') return null
  if ('num' in expr) return expr.num
  if ('col' in expr || 'series' in expr) {
    const x = get('col' in expr ? expr.col : `series:${expr.series}`)
    return typeof x === 'number' && Number.isFinite(x) ? x : null
  }
  const op = Object.keys(expr)[0]
  const [ea, eb] = expr[op] ?? []
  const a = formulaValue(ea, get), b = formulaValue(eb, get)
  if (a == null || b == null) return null
  if (op === 'add') return a + b
  if (op === 'sub') return a - b
  if (op === 'mul') return a * b
  if (op === 'div') return b !== 0 ? a / b : null
  return null
}

/** (owner 2026-12-10, step 5) does a formula read outside data (`{series: TICKER}`)? Its value comes from the
 *  server's daily series (today's close as the server reads it), never recomputed off the 2-second tip. */
export function readsSeries(expr) {
  if (!expr || typeof expr !== 'object') return false
  if ('series' in expr) return true
  const op = Object.keys(expr)[0]
  return Array.isArray(expr[op]) && expr[op].some(readsSeries)
}

const round = (v, d = 4) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 10 ** d) / 10 ** d)
/** (owner 2026-12-09) math ACROSS DAYS on a column's own series: [[date, value]] oldest first → the same dates with
 *  the derived value (null until enough sessions). `over` = { avg | sum | change | pct_change | max | min |
 *  percentile | zscore: N } | { streak: [op, X] } | { days: [N, op, X] } | { thrust: [N, low, high] }. Sessions
 *  without a number are skipped (they are not sessions of this column). */
export function deriveSeries(points, over) {
  if (!over) return points
  const pts = (points ?? []).filter(p => typeof p[1] === 'number' && Number.isFinite(p[1]))
  const v = pts.map(p => p[1])
  const [kind] = Object.keys(over)
  const arg = over[kind]
  const out = new Array(pts.length)
  let streak = 0
  for (let i = 0; i < pts.length; i++) {
    let r = null
    const win = n => (i + 1 >= n ? v.slice(i + 1 - n, i + 1) : null)
    if (kind === 'avg' || kind === 'sum') {
      const w = win(arg)
      if (w) { const s = w.reduce((a, b) => a + b, 0); r = kind === 'avg' ? s / arg : s }
    } else if (kind === 'change' || kind === 'pct_change') {
      if (i >= arg) {
        const a = v[i - arg]
        r = kind === 'change' ? v[i] - a : a !== 0 ? (v[i] / a - 1) * 100 : null
      }
    } else if (kind === 'max' || kind === 'min') {
      const w = win(arg)
      if (w) r = kind === 'max' ? Math.max(...w) : Math.min(...w)
    } else if (kind === 'percentile') {
      const w = win(arg)
      if (w) r = (w.filter(x => x < v[i]).length / (arg - 1)) * 100
    } else if (kind === 'zscore') {
      const w = win(arg)
      if (w) {
        const m = w.reduce((a, b) => a + b, 0) / arg
        const sd = Math.sqrt(w.reduce((a, b) => a + (b - m) ** 2, 0) / arg)
        r = sd > 0 ? (v[i] - m) / sd : null
      }
    } else if (kind === 'streak') {
      streak = OPS[arg[0]]?.(v[i], arg[1]) ? streak + 1 : 0
      r = streak
    } else if (kind === 'days') {
      const w = win(arg[0])
      if (w) r = w.filter(x => OPS[arg[1]]?.(x, arg[2])).length
    } else if (kind === 'thrust') {
      const w = win(arg[0])
      if (w) r = v[i] > arg[2] && Math.min(...w) < arg[1] ? 1 : 0
    }
    out[i] = [pts[i][0], round(r)]
  }
  return out.filter(p => p[1] != null)
}

/** Sessions before today that `over` reads (a streak reads them all). */
export function overSpan(over) {
  const [kind] = Object.keys(over ?? {})
  const arg = over?.[kind]
  if (kind === 'streak') return Infinity
  if (kind === 'days' || kind === 'thrust') return arg[0]
  return Number(arg) || 0
}

/** The number format a metric reads in: a count of groups like a count, a % of groups like a %. */
export const numberKind = m => (m?.measure === 'groups' ? (m?.rule?.as === 'pct' ? 'pct' : 'count') : m?.measure)

/** The cell's text for any custom value: a name as it is, `show` words, else the measure's number format. */
export function displayFor(measure, show, over) {
  if (isPick(measure)) return v => (typeof v === 'string' ? v : '')
  const num = overFmt(over) ?? fmtFor(measure)
  if (!show) return num
  return v => shownOf(show, v) ?? num(v)
}
/** Characters a custom column needs: a list of names is wide, a ✓ narrow, a label its longest words. */
export function customCh(measure, rule) {
  if (isPick(measure)) return (rule?.n ?? 1) > 1 ? 24 : 14
  const show = rule?.show
  if (show?.check) return 3
  if (show?.bands) return Math.max(5, ...[...show.bands.map(b => b[1]), show.else ?? ''].map(w => String(w).length))
  return measure === 'net' || measure === 'median' || measure === 'mean' || measure === 'sum' ? 6 : 5
}
/** A derived value keeps its own format: a streak or count of days is whole, a % change / z-score signed. */
function overFmt(over) {
  const kind = over && Object.keys(over)[0]
  if (!kind) return null
  if (kind === 'streak' || kind === 'days' || kind === 'thrust') return v => (v == null || !Number.isFinite(v) ? '' : String(Math.round(v)))
  if (kind === 'percentile') return v => (v == null || !Number.isFinite(v) ? '' : v.toFixed(0))
  if (kind === 'change' || kind === 'pct_change' || kind === 'zscore') return v => (v == null || !Number.isFinite(v) ? '' : signed(v, 2))
  return null
}
/** A total of volume, short: 3512345678 → "3.51B". */
export function shortTotal(v) {
  if (v == null || !Number.isFinite(v)) return ''
  for (const [unit, of] of [['B', 1e9], ['M', 1e6], ['K', 1e3]]) {
    if (Math.abs(v) >= of * 0.9995) return `${(v / of).toPrecision(3)}${unit}`          // 999,999 reads 1.00M
  }
  return String(Math.round(v))
}
export function fmtFor(measure) {
  if (measure === 'sum') return shortTotal
  if (measure === 'pct') return v => (v == null || !Number.isFinite(v) ? '' : v.toFixed(1))
  if (measure === 'ratio') return v => (v == null || !Number.isFinite(v) ? '' : v.toFixed(2))
  if (measure === 'median' || measure === 'mean') return v => (v == null || !Number.isFinite(v) ? '' : signed(v, 2))
  if (measure === 'formula') return v => (v == null || !Number.isFinite(v) ? '' : Math.abs(v) >= 1000 ? Math.round(v).toLocaleString() : String(round(v, 2)))
  if (measure === 'net') return v => (v == null || !Number.isFinite(v) ? '' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(Math.round(v)).toLocaleString()}`)
  return v => (v == null || !Number.isFinite(v) ? '' : Math.round(v).toLocaleString())
}

/** { tone: 'bull' | 'bear' | 'neutral', level: 1-3 } for a value against its column's sorted history, or null.
 *  better 'neutral' (owner 2026-12-10): rarity only, no good / bad claim (a yield, the dollar, COT positioning).
 *  floors {high, low}: a well-known level (VIX 30): a reading at or past it is at least Strong. */
export function shadeOf(v, sorted, { better = 'higher', signedZero = false, floors = null } = {}) {
  if (v == null || !Number.isFinite(v)) return null
  const floorSide = floors?.high != null && v >= floors.high ? true : floors?.low != null && v <= floors.low ? false : null
  if (!sorted || sorted.length < 40) {
    if (floorSide == null) return null
    const good = better === 'lower' ? !floorSide : floorSide
    return { tone: better === 'neutral' ? 'neutral' : good ? 'bull' : 'bear', level: 2, high: floorSide,
      floor: floorSide ? floors.high : floors.low }
  }
  let lo = 0, hi = sorted.length
  while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid] < v) lo = mid + 1; else hi = mid }
  const pct = (lo / sorted.length) * 100                         // share of days below this value
  let level = 0, high = null
  PCTS.forEach((p, i) => {
    if (pct >= 100 - p) { level = i + 1; high = true }
    if (pct <= p) { level = i + 1; high = false }
  })
  let floor = null
  if (floorSide != null && (!level || floorSide === high || level < 2)) {
    if (level < 2) floor = floorSide ? floors.high : floors.low
    level = Math.max(floorSide === high ? level : 0, 2)
    high = floorSide
  }
  if (!level) return null
  // a signed measure: zero sets the color (a positive net is never red), rarity sets the strength
  const up = signedZero ? v > 0 : high
  if (signedZero && v === 0) return null
  if (better === 'neutral') return { tone: 'neutral', level, high, floor }
  const good = better === 'lower' ? !up : up
  return { tone: good ? 'bull' : 'bear', level, high, floor }
}

const LEVEL_WORDS = ['', 'Notable', 'Strong', 'Extreme']
const LEVEL_PCT = ['', 25, 10, 3]

/** (owner 2026-12-10) a shaded cell's hover words: "Extreme high: top 3% of the last 3 years (bearish)". */
export function shadeWords(s, col) {
  if (!s) return undefined
  const span = col?.window ? `the last ${Math.round(col.window / 252)} years` : 'its history'
  const side = s.high ? 'high' : 'low'
  const where = `${s.high ? 'top' : 'bottom'} ${LEVEL_PCT[s.level]}% of ${span}`
  const mean = s.tone === 'bull' ? ' (bullish)' : s.tone === 'bear' ? ' (bearish)' : ''
  return `${LEVEL_WORDS[s.level]} ${side}: ${s.floor ? `past ${s.floor}` : where}${mean}`
}

/** (owner 2026-12-10) the sorted history a value is ranked against: the whole history, or (`window` N, a column of
 *  outside data, whose levels trend for decades) the N sessions before `date`, so a past day's color never changes.
 *  `pts` = [[date, value]] oldest first; `cache` keeps one sort per (column, day). */
export function rankBase(pts, sortedAll, window, date, cache) {
  if (!window || !date || !pts?.length) return sortedAll
  const hit = cache?.get(date)
  if (hit) return hit
  let lo = 0, hi = pts.length
  while (lo < hi) { const mid = (lo + hi) >> 1; if (pts[mid][0] < date) lo = mid + 1; else hi = mid }
  const out = pts.slice(Math.max(0, lo - window), lo).map(p => p[1]).filter(Number.isFinite).sort((a, b) => a - b)
  cache?.set(date, out)
  return out
}

/** A metric that counts stocks meeting a condition has a list per day; a median / mean of a field does not. */
export const listable = m => !!m?.rule?.when && !['median', 'mean', 'sum', 'top', 'bottom', 'groups'].includes(m?.measure) && /^[0-9a-f]{12}$/.test(m?.id ?? '')

/** True while any column's history is queued or being built. */
export const historyFilling = d =>
  Object.values(d?.columns ?? {}).some(c => ['queued', 'running'].includes(c?.history?.state))

export default function useMonitorCustomColumns(tip) {
  const { metrics } = useCustomMetrics()
  const pending = useMemo(() => metrics.length > 0, [metrics])
  // a history on its way is re-read every 2 s (it arrives in seconds, newest years first — owner 2026-12-07); a settled
  // one each 5 minutes (a close is added once a day). ⛔ A NUMBER, not a function of the data: swr re-asks a function
  // only when its timer fires, so a column added mid-wait would sit out the 5 minutes (swr-first-render-config-trap).
  const [filling, setFilling] = useState(false)
  const { data, mutate } = useSWR(pending ? `${CUSTOM_URL}/daily` : null, jsonFetcher, {
    revalidateOnFocus: false, shouldRetryOnError: false,
    refreshInterval: filling ? 2_000 : 300_000,
  })
  useEffect(() => { setFilling(historyFilling(data)) }, [data])
  // the columns and their (derived) history: once per load, not per 2-second tip
  const built = useMemo(() => {
    const columns = data?.columns ?? {}
    const cols = metrics.map(m => ({
      key: m.key, label: m.name, group: CUSTOM_COL_GROUP, custom: true, measure: m.measure, readback: m.readback,
      better: m.better, fmt: displayFor(numberKind(m), m.rule?.show, m.rule?.over),
      history: columns[m.key]?.history ?? { state: null }, over: m.rule?.over ?? null,
      expr: m.measure === 'formula' ? m.rule?.expr : null,
      ch: customCh(m.measure, m.rule),
      tone: m.shade?.tone ?? m.better, window: m.shade?.window ?? null, floors: m.shade?.floors ?? null,
      // (owner 2026-12-08) a cell opens the stocks meeting the rule that day (liveDrill.drillTarget)
      customId: listable(m) ? m.id : null,
    }))
    const byDate = {}
    const sorted = {}
    const base = {}
    const derived = {}
    const windows = {}
    for (const c of cols) {
      base[c.key] = columns[c.key]?.points ?? EMPTY
      const pts = deriveSeries(base[c.key], c.over)
      derived[c.key] = pts
      windows[c.key] = new Map()
      byDate[c.key] = new Map(pts.map(([d, v]) => [d, v]))
      sorted[c.key] = pts.map(p => p[1]).filter(Number.isFinite).sort((a, b) => a - b)
    }
    return { cols, byDate, sorted, base, derived, windows }
  }, [metrics, data])
  return useMemo(() => {
    const { cols, byDate, sorted, base, derived, windows } = built
    // today's live value: the tip's (a formula: off the live row and the other columns' live values, as its history
    // reads their stored ones), then the column's own across-days math on its recent sessions
    const rawLive = (c, r) => (c.expr && readsSeries(c.expr) ? undefined : c.expr
      ? formulaValue(c.expr, k => (k.startsWith('custom:') ? tip?.custom?.[k] ?? null : r[k]))
      : tip?.custom?.[c.key])
    const liveOf = (c, r) => {
      const raw = rawLive(c, r)
      if (!(Number.isFinite(raw) || (typeof raw === 'string' && raw))) return undefined
      if (!c.over) return raw
      const prior = base[c.key].filter(p => p[0] < r.date)
      const got = deriveSeries([...prior.slice(-overSpan(c.over)), [r.date, raw]], c.over)
      const last = got[got.length - 1]
      return last && last[0] === r.date ? last[1] : undefined
    }
    const mergeRow = r => {
      if (!r || !cols.length) return r
      const add = {}
      for (const c of cols) {
        const live = r._live ? liveOf(c, r) : undefined
        add[c.key] = live !== undefined ? live : byDate[c.key].get(r.date) ?? null
      }
      return { ...r, ...add }
    }
    const merge = rows => (cols.length ? rows.map(mergeRow) : rows)
    const shade = (col, v, date) => shadeOf(v, rankBase(derived[col.key], sorted[col.key], col.window, date,
      windows[col.key]), {
      better: col.tone ?? col.better, floors: col.over ? null : col.floors,
      signedZero: col.measure === 'net' || col.measure === 'median' || col.measure === 'mean',
    })
    return { cols, byKey: Object.fromEntries(cols.map(c => [c.key, c])), merge, mergeRow, shade, shadeWords,
      refresh: mutate }
  }, [built, tip, mutate])
}
