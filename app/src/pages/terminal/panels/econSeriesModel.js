// ECOS's pure half (2026-11-28): any economic series the econ service publishes, charted. No React.
//
// The econ member API (api/routers/econ.py over api/services/econ/serving.py), dark behind ECON_ENABLED (unset:
// the FastAPI 404 to every caller, before the gate), chart-data gate (`require_bars_access`: 401 signed out, 403 a
// plan without chart data):
//   GET /api/econ/catalog               every servable series' meta (whitelisted from the registry; 136 today) and
//                                       each source's notice text (`attributions`)
//   GET /api/econ/series/{SYM}?start=   one series: meta, currentness (the next release), columns, points
//                                       [t (first available, epoch s), v, ps, pe (the period), pit]
// A series the registry does not serve, or one with nothing published, is a 404 `not_found` / `no_data`: the
// catalog read answered, so the feature is on and the 404 is about the series.
//
// ⛔ A MISSING VALUE IS A BREAK IN THE LINE, NEVER 0. ⛔ Every value goes through the econ unit grammar the ECON
// board uses (economyModel.valueText): nothing here formats a number by hand. ⛔ Each agency's notice is shown.
import {
  creditLines, econFailure, measureOf, nextReleaseOf, periodText, pointsOf, valueText,
} from './economyModel'
import { SPAN_LABELS, dayWords, dayX, lineChart, parseSpan, spanStart, thinPoints } from './seriesLineModel'

export const ECOS_CODE = 'ECOS'
export const ECOS_WHAT = 'The economic series'
export const ECOS_SOURCE = "UCT economic data (each series from its agency's own release)"
export const ECOS_CATALOG_URL = '/api/econ/catalog'
/** YOUR default (the integrator's): the first row of the ECON board, CPI from a year earlier. */
export const ECOS_DEFAULT_SYMBOL = 'USCPIYOY'
export const ECOS_DEFAULT_SPAN = '10Y'
export const ECOS_SPAN_WORDS = Object.freeze(['1Y', '2Y', '5Y', '10Y', '20Y', 'HISTORY'])
export const ECOS_POLL_MS = 2 * 60 * 1000

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null)
const isDay = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s)

/** A typed series symbol: every series the registry serves starts US (USCPIYOY, USUNRATE). Five or more characters,
 *  or four with a digit (USM2, USU6): every ticker the site follows that starts US is all letters and at most four
 *  long (USB, USFD, USLM), so none reads as a series. */
export const ECOS_SYMBOL_RE = /^US(?:[A-Z0-9]{3,30}|[A-Z]\d|\d[A-Z0-9])$/
export function parseEconSymbol(tok) {
  const t = String(tok ?? '').trim().toUpperCase()
  return ECOS_SYMBOL_RE.test(t) ? t : null
}
export const normEcosSpan = (s) => parseSpan(s) || ECOS_DEFAULT_SPAN
export const normEcosSymbol = (s) => parseEconSymbol(s) || ECOS_DEFAULT_SYMBOL
/** The command tokens: the symbol unless it is the default, then the span unless it is the default. */
export function ecosCommandArgs({ symbol, span } = {}) {
  const out = []
  if (normEcosSymbol(symbol) !== ECOS_DEFAULT_SYMBOL) out.push(normEcosSymbol(symbol))
  if (normEcosSpan(span) !== ECOS_DEFAULT_SPAN) out.push(normEcosSpan(span))
  return out
}

export function ecosSeriesUrl(symbol, span, today) {
  const s = normEcosSymbol(symbol)
  const start = spanStart(normEcosSpan(span), today)
  return `/api/econ/series/${encodeURIComponent(s)}${start ? `?start=${start}` : ''}`
}

/** The catalog -> the picker: [{ category, series: [{ symbol, name }] }] (categories and names A to Z), and a
 *  lookup by symbol. null when the answer is not the route's shape. */
export function ecosCatalog(body) {
  if (!isObj(body) || !Array.isArray(body.series)) return null
  const bySym = new Map()
  for (const m of body.series) {
    const sym = isObj(m) ? str(m.symbol)?.toUpperCase() : null
    if (sym && !bySym.has(sym)) bySym.set(sym, m)
  }
  const groups = new Map()
  for (const [sym, m] of bySym) {
    const cat = str(m.category) || 'Other'
    if (!groups.has(cat)) groups.set(cat, [])
    groups.get(cat).push({ symbol: sym, name: str(m.short_name) || str(m.name) || sym })
  }
  const picker = [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))
    .map(([category, series]) => ({ category, series: series.sort((a, b) => a.name.localeCompare(b.name)) }))
  return { picker, bySym, count: bySym.size, attributions: isObj(body.attributions) ? body.attributions : {} }
}

/** The day a point stands for: its period end, else its start. */
const dayOf = (p) => p.pe || p.ps || null

/**
 * The series answer -> the panel: { state, meta, name, measure, latest, chart, words, ... }.
 *   ok         a line (or one value) to show
 *   empty      the span holds no value (the series has history before it)
 *   bad_shape  not the route's shape (drawn as a failed read)
 */
export function ecosRead(body, { symbol, span = ECOS_DEFAULT_SPAN, catalog = null, today = null } = {}) {
  if (!isObj(body) || !Array.isArray(body.points)) return { state: 'bad_shape' }
  const sym = normEcosSymbol(symbol)
  if (typeof body.symbol === 'string' && body.symbol.toUpperCase() !== sym) return { state: 'bad_shape' }
  const meta = isObj(body.meta) ? body.meta : (catalog?.bySym.get(sym) || {})
  const pts = pointsOf(body.points, Array.isArray(body.columns) && body.columns.length ? body.columns : undefined)
    .filter((p) => isDay(dayOf(p)))
  const valued = pts.filter((p) => Number.isFinite(p.v))
  const latest = valued[valued.length - 1] || null
  const first = valued[0] || null
  const line = thinPoints(pts.map((p) => ({ x: dayX(dayOf(p)), v: Number.isFinite(p.v) ? p.v : null })), 600)
  const chart = lineChart([{ key: 'series', points: line }])
  const s0 = chart?.series[0]
  const name = str(meta.short_name) || str(meta.name) || sym
  const gaps = pts.length - valued.length
  const fmt = (v) => valueText(v, meta) ?? String(v)
  const words = chart
    ? `${name}, ${dayWords(dayOf(first))} to ${dayWords(dayOf(latest))}: low ${fmt(s0.low.v)}, high ${fmt(s0.high.v)}, latest ${fmt(latest.v)}.`
      + (gaps ? ` ${gaps} ${gaps === 1 ? 'period has' : 'periods have'} no value, and the line breaks there.` : '')
    : ''
  const credits = creditLines([{ state: 'ok', meta, retrievedAt: Number.isInteger(body.retrieved_at) ? body.retrieved_at : null, latest }],
    catalog?.attributions || {}, { today })
  return {
    state: valued.length ? 'ok' : 'empty',
    symbol: sym,
    meta,
    name,
    measure: measureOf(meta),
    derived: isObj(meta.derivation),
    agency: isObj(meta.source) ? str(meta.source.agency) : null,
    officialUrl: isObj(meta.source) ? str(meta.source.official_url) : null,
    spanLabel: SPAN_LABELS[normEcosSpan(span)],
    latest: latest ? { text: fmt(latest.v), period: periodText(latest, meta), t: latest.t } : null,
    first: first ? { text: fmt(first.v), period: periodText(first, meta) } : null,
    chart,
    words,
    fromText: first ? dayWords(dayOf(first)) : '',
    toText: latest ? dayWords(dayOf(latest)) : '',
    rangeText: chart ? `${fmt(chart.min)} to ${fmt(chart.max)}` : '',
    next: nextReleaseOf(body.currentness, today),
    count: valued.length,
    historyStart: str(meta.history_start),
    credits,
  }
}

/** A failed read in words: the ECON board's (the same data and gate). `which` says which read failed: a 404 on the
 *  catalog is the switched-off server; on a series it is that series (not served, or nothing published). */
export function ecosFailure(err, { which = 'catalog' } = {}) {
  const f = econFailure(err)
  if (f.state === 'off' && which === 'series') {
    return { kind: 'empty', state: 'not_held', title: 'This series has nothing published here.', hint: 'Pick another series from the list.', retry: false }
  }
  if (f.state === 'off') {
    return { ...f, hint: 'The official series this panel charts (inflation, jobs, growth, housing, rates, money, energy) are not served here right now. Nothing is wrong with your account.' }
  }
  return f
}
