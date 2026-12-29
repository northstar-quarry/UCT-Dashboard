// METR's pure half (no React): the choice, the question asked of the server, and what the picture and the table show.
//   GET /api/screener/history                                           the metrics held and the day each begins
//   GET /api/screener/history/{key}?symbols=NVDA,AMD&span=5Y&group=industry   { dates, series, group, begins, weekly, notes }
// Every number is the Screener's own for that day, written with the Screener's own format (columnDefs).
//
// ⛔ A MISSING VALUE IS A BREAK, NEVER 0. ⛔ A METRIC WHOSE HISTORY STARTS LATE SAYS WHEN.
import { COLUMN_DEFS } from '../../screener/columnDefs'
import { METR_GROUPS, METR_MAX_PEERS, METR_METRICS, METR_SPANS, metricByKey, metricOfWord } from './metricHistoryWords'
import { dayWords, dayX, lineChart } from './seriesLineModel'

export const METR_CODE = 'METR'
export const METR_WHAT = 'The metric history'
export const METR_SOURCE = 'UCT Screener'
export const METR_CATALOG_URL = '/api/screener/history'
export const DEFAULT_METRIC = 'rs_rank'
export const DEFAULT_SPAN = '5Y'

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const fin = (v) => typeof v === 'number' && Number.isFinite(v)
const TICKER = /^[A-Z][A-Z0-9.-]{0,9}$/
const clean = (t) => String(t ?? '').trim().toUpperCase().replace(/^\$/, '').replace(/\//g, '-')
const WORD_OF_GROUP = Object.fromEntries(Object.entries(METR_GROUPS).map(([w, k]) => [k, w]))

/** The command's words (or an earlier choice) -> the choice, with the defaults filled in. */
export function normChoice({ metric, span, group, peers } = {}, sym) {
  const out = []
  for (const p of Array.isArray(peers) ? peers : []) {
    const t = clean(p)
    if (TICKER.test(t) && t !== sym && !out.includes(t) && out.length < METR_MAX_PEERS) out.push(t)
  }
  return {
    metric: metricOfWord(metric) || DEFAULT_METRIC, span: METR_SPANS.includes(span) ? span : DEFAULT_SPAN,
    group: WORD_OF_GROUP[group] ? group : null, peers: out,
  }
}

/** The choice as the words after the code; the defaults are left out. */
export function metrCommandArgs({ metric, span, group, peers }) {
  return [
    ...(metric !== DEFAULT_METRIC ? [metricByKey(metric).word] : []), ...(span !== DEFAULT_SPAN ? [span] : []),
    ...(group ? [WORD_OF_GROUP[group]] : []), ...peers.map((p) => `$${p}`),
  ]
}

export const historyUrl = (sym, { metric, span, group, peers }) => `${METR_CATALOG_URL}/${metric}?symbols=${encodeURIComponent([sym, ...peers].join(','))}&span=${span}${group ? `&group=${group}` : ''}`

/** The catalogue -> the picker's groups, in this file's order. null when it is no catalogue. */
export function readCatalog(body) {
  if (!isObj(body) || !Array.isArray(body.columns)) return null
  const begins = new Map(body.columns.filter((c) => isObj(c) && typeof c.key === 'string').map((c) => [c.key, c.begins || null]))
  const groups = []
  for (const m of METR_METRICS) {
    if (!begins.has(m.key)) continue
    let g = groups.find((x) => x.group === m.group)
    if (!g) { g = { group: m.group, metrics: [] }; groups.push(g) }
    g.metrics.push(m)
  }
  return { begins, groups, count: groups.reduce((n, g) => n + g.metrics.length, 0) }
}

/** A typed ticker to compare -> { sym } or { error }. */
export function peerInput(raw, { sym, peers }) {
  const t = clean(raw)
  if (!t) return { error: 'Type a ticker to compare, like AMD.' }
  if (!TICKER.test(t)) return { error: `${t} is not a ticker. A ticker is letters, like AMD or BRK-B.` }
  if (t === sym) return { error: `${t} is the main ticker already.` }
  if (peers.includes(t)) return { error: `${t} is compared already.` }
  return peers.length >= METR_MAX_PEERS ? { error: `Up to ${METR_MAX_PEERS} more can be compared. Remove one first.` } : { sym: t }
}

const LETTERS = ['E', 'D', 'C', 'B', 'A']
const GRADED = new Set(['accdis', 'sponsorship'])
/** One value in the Screener's own format; a letter grade is stored as 1 (E) to 5 (A). */
export function valueText(key, v) {
  if (!fin(v)) return 'no value'
  if (GRADED.has(key)) return LETTERS[Math.round(v) - 1] || 'no value'
  return String(COLUMN_DEFS[key]?.fmt?.(v) ?? v)
}

/** Valuation runs to thousands when earnings near zero, which would flatten every other day to a line on the floor. */
const RUNS_AWAY = new Set(['pe_ttm', 'pe_fwd', 'peg', 'ps', 'pb', 'p_fcf', 'ev_ebitda', 'ev_sales', 'debt_to_equity', 'payout_ratio', 'income_quality', 'eps_growth', 'eps_past_5y_growth', 'eps_surprise_last'])
/** The highest and lowest value drawn: far past where nine days in ten sit, a day is cut off (and that is said). */
export function drawnRange(key, values) {
  const v = values.filter(fin).sort((a, b) => a - b)
  if (!RUNS_AWAY.has(key) || v.length < 20) return null
  const at = (q) => v[Math.min(v.length - 1, Math.floor(q * v.length))]
  const [low, high] = [at(0.05), at(0.95)]
  const room = Math.max(high - low, Math.abs(high) * 0.1, 1e-9)
  const range = { low: low - room, high: high + room }
  return v[0] < range.low || v[v.length - 1] > range.high ? range : null
}

const HEIGHT = 200
const WIDTH = 640
/** The answer -> what is drawn. null when it is not this question's answer in the shape expected. */
export function metrView(body, { key }) {
  if (!isObj(body) || body.column !== key || !Array.isArray(body.dates) || !Array.isArray(body.series)) return null
  const dates = body.dates
  const lines = body.series.map((s) => ({ key: s.symbol, symbol: s.symbol, name: s.symbol, values: s.values }))
  const g = isObj(body.group) ? body.group : null
  if (g && Array.isArray(g.values)) lines.push({ key: 'group', symbol: null, name: `${g.name} median`, values: g.values })
  if (lines.some((l) => !Array.isArray(l.values) || l.values.length !== dates.length)) return null
  const rows = lines.map((l) => {
    const have = l.values.map((v, i) => ({ v, i })).filter((p) => fin(p.v))
    const text = (p) => (p ? { text: valueText(key, p.v), day: dayWords(dates[p.i]) } : null)
    const by = (better) => have.reduce((a, p) => (!a || better(p.v, a.v) ? p : a), null)
    return { ...l, count: have.length, first: text(have[0]), last: text(have[have.length - 1]), low: text(by((a, b) => a < b)), high: text(by((a, b) => a > b)) }
  })
  const all = lines.flatMap((l) => l.values)
  const range = drawnRange(key, all)
  const cut = (v) => (!fin(v) ? null : range ? Math.min(range.high, Math.max(range.low, v)) : v)
  const xs = dates.map(dayX)
  const chart = lineChart(lines.map((l) => ({ key: l.key, points: l.values.map((v, i) => ({ x: xs[i], v: cut(v) })) })), { w: WIDTH, h: HEIGHT })
  const scale = chart ? [chart.max, (chart.max + chart.min) / 2, chart.min].map((v, i) => ({ at: 8 + i * ((HEIGHT - 16) / 2), text: valueText(key, v) })) : []
  const zero = chart && chart.min < 0 && chart.max > 0 ? 8 + (1 - (0 - chart.min) / (chart.max - chart.min)) * (HEIGHT - 16) : null
  const newest = Math.max(-1, ...lines.map((l) => l.values.findLastIndex(fin)))
  return {
    dates, xs, rows, chart, scale, height: HEIGHT, zero, range, weekly: !!body.weekly, begins: body.begins || null, groupInfo: g,
    notes: (Array.isArray(body.notes) ? body.notes : []).filter((n) => typeof n === 'string'),
    newest: newest >= 0 ? dates[newest] : null, silent: rows.filter((r) => r.symbol && !r.count).map((r) => r.symbol),
  }
}

/** The day nearest to `share` (0 to 1) of the picture's width. */
export function dayAt(view, share) {
  const { xMin, xMax } = view.chart
  const x = xMin + Math.min(1, Math.max(0, share)) * (xMax - xMin)
  let best = 0
  view.xs.forEach((v, i) => { if (Math.abs(v - x) < Math.abs(view.xs[best] - x)) best = i })
  return best
}
export const shareOf = (view, i) => (view.xs[i] - view.chart.xMin) / (view.chart.xMax - view.chart.xMin || 1)

/** A failed read in words. */
export function metrFailure(err) {
  if (err?.status === 402 || err?.status === 403) return { kind: 'locked', state: 'locked', retry: false, title: 'Metric history is part of a paid plan.' }
  if (err?.status === 404) return { kind: 'locked', state: 'off', retry: false, title: 'Metric history is not on this server yet.' }
  return { kind: 'error', state: 'error', retry: true, title: 'The metric history could not be read just now.' }
}
