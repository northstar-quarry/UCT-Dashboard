// app/src/components/chart/engine/memberSeries.js
//
// ─── ⭐ H1 / H2 / I1 / I3 (2026-11-29) — A MEMBER'S OWN DATA SERIES, AS THE CHART READS IT ───────────────────────────
//
// A formula reads the member's series as `sym('MY:<NAME>', close)`. The bars come from `/api/bars/MY:<NAME>` like any
// symbol's (`secondaryBars.js`), answered by `api/services/member_series.py` for the member who owns it and nobody
// else, with a `freshness` block (`data_freshness.member_block`): where its history begins and on what basis, when
// its next value is due, from which day it is late, and a failed fetch by day and reason.
//
// This module owns only the words and the member's catalog (the list `GET /api/member-series` answers), which the
// proof badge reads to state where each series' history begins by name. It decides no placement: the server does.
import { MEMBER_SERIES_TICKER, OWN_DATA_READ_TICKER, FORMULA_DATA_READS } from './ast/parse.js'

export { MEMBER_SERIES_TICKER, OWN_DATA_READ_TICKER }
export const MEMBER_SERIES_FAMILY = 'member-series'
export const MEMBER_SERIES_PATH = '/api/member-series'

/** Is `ticker` a member data series (`MY:<NAME>`)? */
export function isMemberSeriesTicker(ticker) {
  return typeof ticker === 'string' && MEMBER_SERIES_TICKER.test(ticker.trim().toUpperCase())
}

// ─── ⭐ G14 (2026-11-30) — THE MEMBER'S OWN JOURNAL, POSITIONS AND ALERTS ──────────────────────────────────────────
//
// `MY:OWN_*` (`api/services/member_own_data.py`). These four are read ON THE CHART'S OWN SYMBOL: an AAPL entry is never
// drawn on another symbol's chart, so the chart asks `/api/bars/MY:OWN_ENTRIES@AAPL` and files the answer under the
// formula's own ticker (`useSecondarySources.js::chartBarsWindows`). Mirrors the server's `CHART_SCOPED`
// (`tests/test_member_own_data.py` reads this line and pins them equal).
export const OWN_DATA_CHART_SCOPED = Object.freeze(['MY:OWN_ENTRIES', 'MY:OWN_EXITS', 'MY:OWN_SHARES', 'MY:OWN_ALERTS'])

/** Is `ticker` an own-data read a formula may name (`parse.js::OWN_DATA_READ_TICKER`)? */
export function isOwnDataReadTicker(ticker) {
  return typeof ticker === 'string' && OWN_DATA_READ_TICKER.test(ticker)
}

/** Is `ticker` one of the member's own-data series read on the chart's symbol? */
export function isChartScopedOwnData(ticker) {
  return typeof ticker === 'string' && OWN_DATA_CHART_SCOPED.includes(ticker.trim().toUpperCase())
}

// ⭐⭐ (2026-11-30, gaps #5 + #8) — UCT's sector / industry / theme reads (`SECTOR:ETF`, `INDUSTRY:RANK`, `THEME:A50`, …:
// `api/services/universe_pit.py`) are read on the chart's own symbol too: `/api/bars/SECTOR:ETF@AAPL` answers AAPL's
// sector fund as UCT recorded AAPL's sector on each session. Derived from the vocabulary's family, never listed here.
export const UNIVERSE_SYMBOL_FAMILY = 'uct_universe_symbol'
// ⭐⭐ (2026-12-01, D3-A) — and the screener's per-stock columns (`SCR:IV_RANK`, `SCR:PE_FWD`, …:
// `api/services/screener_series.py`): `/api/bars/SCR:IV_RANK@AAPL` answers AAPL's screener value on each archived session.
export const SCREENER_SYMBOL_FAMILY = 'uct_screener_symbol'
const CHART_SCOPED_FAMILIES = Object.freeze([UNIVERSE_SYMBOL_FAMILY, SCREENER_SYMBOL_FAMILY])

/** Is `ticker` one of UCT's sector / industry / theme or screener-column reads (read on the chart's symbol)? */
export function isChartScopedUniverseRead(ticker) {
  const t = String(ticker || '').trim().toUpperCase()
  return Object.prototype.hasOwnProperty.call(FORMULA_DATA_READS, t) &&
    CHART_SCOPED_FAMILIES.includes(FORMULA_DATA_READS[t].family)
}

/** The symbol the chart fetches for `ticker` on a chart of `chartSymbol`: `MY:OWN_ENTRIES@AAPL` for a chart-scoped
 *  own-data series (and `SECTOR:ETF@AAPL` for a sector / industry / theme read), the ticker itself for anything else,
 *  and null when a chart-scoped one has no chart symbol (it is then never asked for, and the binder names it as not
 *  in hand). */
export function ownDataFetchSymbol(ticker, chartSymbol) {
  const t = String(ticker || '').trim().toUpperCase()
  if (!isChartScopedOwnData(t) && !isChartScopedUniverseRead(t)) return t
  const s = String(chartSymbol || '').trim().toUpperCase()
  return /^[A-Z][A-Z0-9.-]{0,9}$/.test(s) ? `${t}@${s}` : null
}

/** The sentence naming where a series' history begins, by name (the server's own words, mirrored). */
export function memberHistorySentence(ticker, basis, begins) {
  const t = String(ticker || '').toUpperCase()
  if (!begins) return `Your series ${t} holds no values yet.`
  if (basis === 'recorded') {
    return `Your series ${t} begins ${begins}, the day UCT first recorded it. Its source gives no dates, so nothing before that day is drawn.`
  }
  return `Your series ${t} begins ${begins}, the first dated value in your data.`
}

/** The words a member reads a series back in (the freshness strip and the late-bar sentence put them first). */
export function memberSeriesWords(ticker, freshness = null) {
  const f = freshness && typeof freshness === 'object' ? freshness : {}
  const basis = f.historyBasis === 'recorded'
    ? 'recorded by UCT each day from the day it was connected'
    : 'your own dated values'
  const failed = f.failedOn && f.failedWhy ? `; UCT's fetch on ${f.failedOn} failed: ${f.failedWhy}` : ''
  return `your data series ${String(ticker).toUpperCase()} (${basis}${failed})`
}

// ─── the member's catalog (history begins, by name) ─────────────────────────────────────────────────────────────────

let _catalog = null          // Map ticker -> {historyBegins, basis, history}
let _inflight = null
const _subs = new Set()

/** Replace the catalog with the server's list (`GET /api/member-series`'s `series`). */
export function setMemberSeriesCatalog(list) {
  const m = new Map()
  for (const s of Array.isArray(list) ? list : []) {
    if (s && typeof s.ticker === 'string') {
      m.set(s.ticker.toUpperCase(), { historyBegins: s.historyBegins || null, basis: s.basis || null,
        history: typeof s.history === 'string' ? s.history : memberHistorySentence(s.ticker, s.basis, s.historyBegins) })
    }
  }
  _catalog = m
  for (const fn of [..._subs]) { try { fn() } catch { /* a listener never breaks the rest */ } }
}

/** The catalog entry for a ticker, or null (not loaded yet, or the member holds no such series). */
export function memberSeriesInfo(ticker) {
  return _catalog ? (_catalog.get(String(ticker || '').trim().toUpperCase()) || null) : null
}

export function memberSeriesCatalogLoaded() { return _catalog !== null }

export function onMemberSeriesChange(fn) {
  _subs.add(fn)
  return () => _subs.delete(fn)
}

/** Load the catalog once (and again after `refreshMemberSeriesCatalog`). Never throws. */
export function ensureMemberSeriesCatalog(fetchImpl = (typeof fetch === 'function' ? fetch : null)) {
  if (_catalog !== null || _inflight || !fetchImpl) return _inflight
  _inflight = Promise.resolve()
    .then(() => fetchImpl(MEMBER_SERIES_PATH, { credentials: 'same-origin' }))
    .then((r) => (r && r.ok ? r.json() : null))
    .then((body) => { if (body && Array.isArray(body.series)) setMemberSeriesCatalog(body.series) })
    .catch(() => {})
    .finally(() => { _inflight = null })
  return _inflight
}

export function refreshMemberSeriesCatalog(fetchImpl) {
  _catalog = null
  return ensureMemberSeriesCatalog(fetchImpl)
}

/** Tests only. */
export function _resetMemberSeriesCatalog() {
  _catalog = null
  _inflight = null
  _subs.clear()
}
