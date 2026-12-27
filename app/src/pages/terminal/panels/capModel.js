// CAP's pure half (2026-11-28): one company's market cap over time, from the Market Cap V1 member API.
// No React. The Agent can reuse it.
//
// Three reads of api/routers/marketcap_pit.py (read-only over published, hash-verified build documents,
// api/services/marketcap/pit_serving.py), all behind the chart-data gate (`require_bars_access`: 401 signed
// out, 403 a plan without chart data) and all DARK behind `MCAP_PIT_ENABLED` (unset: the FastAPI 404 to
// every caller, before the gate):
//   GET /api/marketcap/pit-status          no values: the build, its currentness. Read only to tell "switched
//                                          off" (404 here too) from "this ticker is not held" (404 on the series)
//   GET /api/marketcap/pit/{T}?start=      the daily company-level market cap: points [[day, usd]], gaps
//                                          [{start, end, reason, n_days}] (every missing day reason-coded,
//                                          never 0), structure [{start, end, classes, kind, reason, components}]
//   GET /api/marketcap/pit/{T}/latest      the newest valued day, company and this share class's own value
// 503 `market_cap_unavailable`: the server has no verified build to read (retry later).
//
// ⛔ THE ANSWER CARRIES NO SHARE COUNT. The builds hold share states (state_run) but the served document is
// market cap, gaps and the share-class structure only, so this panel cannot draw shares outstanding or a
// buyback, and says so. It never divides the cap by a price to invent one.
// ⛔ A MISSING DAY IS A GAP, NEVER 0: a gap run breaks the line, and its reason is said in words.
import { formatCompactTerminal } from '../../../lib/presentation/presentationPrimitives'
import { SPAN_LABELS, dayWords, dayX, lineChart, parseSpan, spanStart, thinPoints } from './seriesLineModel'

export const CAP_CODE = 'CAP'
export const CAP_WHAT = 'Market cap history'
export const CAP_SOURCE = "UCT Market Cap (share counts from SEC filings, valued at UCT's stored daily closes)"
export const CAP_STATUS_URL = '/api/marketcap/pit-status'
export const CAP_DEFAULT_SPAN = '5Y'
/** The span words CAP takes (seriesLineModel's: CAP and ECOS share them). */
export const CAP_SPAN_WORDS = Object.freeze(['1Y', '2Y', '5Y', '10Y', '20Y', 'HISTORY'])
export const normCapSpan = (s) => parseSpan(s) || CAP_DEFAULT_SPAN
/** The command tokens for a span (the default is the bare command). */
export const capCommandArgs = ({ span } = {}) => (normCapSpan(span) === CAP_DEFAULT_SPAN ? [] : [normCapSpan(span)])

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const isDay = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s)
const cleanSym = (s) => String(s || '').trim().toUpperCase()

export function capSeriesUrl(sym, span, today) {
  const t = cleanSym(sym)
  if (!t) return null
  const start = spanStart(normCapSpan(span), today)
  return `/api/marketcap/pit/${encodeURIComponent(t)}${start ? `?start=${start}` : ''}`
}
export const capLatestUrl = (sym) => (cleanSym(sym) ? `/api/marketcap/pit/${encodeURIComponent(cleanSym(sym))}/latest` : null)

/** '$2.41T', '$812.0M' (the terminal ladder). */
export const usdText = (v) => formatCompactTerminal(v, { money: true, absent: null })

// The build's reason codes (api/services/marketcap/reasons.py) in a trader's words. Anything else is said
// as its code, never hidden.
export const GAP_WORDS = Object.freeze({
  PRE_EDGAR_NO_AUTHORITATIVE_SHARE_EVIDENCE: 'before SEC filings were online, so no share count can be proven',
  PRE_FIRST_AUTHORITATIVE_SHARE_EVIDENCE: 'before the first filing that states the share count',
  TICKER_REUSE_DIFFERENT_ISSUER: 'the symbol belonged to a different company then',
  IPO_CAPITALIZATION_UNRESOLVED: 'the share count at the listing is not settled',
  MULTI_CLASS_UNRESOLVED: 'more than one share class, and how they add up is not settled',
  COMPLEX_CAPITAL_STRUCTURE_UNRESOLVED: 'a complex share structure (units, tracking or exchangeable shares)',
  ADR_RATIO_UNRESOLVED: 'the ADR-to-share ratio is not settled',
  SHARE_STATE_STALE: 'the last stated share count is too old to use',
  CORPORATE_ACTION_HOLD: 'held for a corporate action (a split or similar) still being checked',
  SOURCE_CONFLICT: 'the filings disagree on the share count',
  QUARANTINED: 'held back after a check failed',
  WITHHELD: 'held back after a check failed',
  NO_VALID_PRICE: 'no usable closing price that day',
  NOT_YET_LISTED: 'not listed yet',
  DELISTED: 'no longer listed',
  SHARE_COUNT_SCALE_UNRESOLVED: 'a large jump in the share count is not yet confirmed',
  SUSPICIOUS_SHARE_COUNT: 'a stated share count looks like a placeholder',
  SPLIT_BASIS_UNRESOLVED: 'a split falls between the count and the filing, so the basis is unclear',
  REVERSE_SPLIT_RECOUNT_PENDING: 'a reverse split: waiting for a share count stated after it',
  CORPORATE_ACTION_UNLISTED_SPLIT_SUSPECTED: 'the price moved like a split the records do not show',
  HISTORICAL_SPLIT_EVIDENCE_UNRESOLVED: 'old split history that cannot be proven',
  TRADING_BREAK_RECOUNT_PENDING: 'a long trading break: waiting for a fresh share count',
  PRE_LISTING_EVIDENCE_ONLY: 'only share counts dated before trading began',
  REGISTERED_ISSUANCE_EXCEEDS_SHARE_STATE: 'the company registered far more new shares than it had, so its count may be out of date',
  SUCCESSOR_ISSUER_RELATIONSHIP_UNRESOLVED: 'trading from before this company existed in its present form, and the link is not proven',
  PREDECESSOR_DIFFERENT_ECONOMIC_ENTITY: 'before a merger or spin-off, when it was a different company',
  PRICE_BASIS_INCONSISTENT_WITH_CORPORATE_ACTION: 'the price and the share count moved the same way around a split, so one of them is off',
  LEDGER_SPLIT_UNRESOLVED: 'a recorded split that the share counts neither confirm nor rule out',
  FOREIGN_MULTI_CLASS_UNRESOLVED: 'a foreign company with several share classes, and how they add up is not settled',
  BUG: 'held back after a check failed',
  OTHER_EXPLAINED: 'held back for a reason noted in the build',
})
export const gapWords = (reason) => GAP_WORDS[reason] || `held back (${String(reason || 'no reason given')})`

const KIND_WORDS = Object.freeze({
  SINGLE: 'one listed share class',
  MULTI_LISTED: 'several listed share classes, added together',
  LISTED_PLUS_CONVERTIBLE: 'a listed class plus classes that convert into it',
  ADR: 'American depositary shares',
  UNRESOLVED: 'not settled',
})
export const kindWords = (k) => KIND_WORDS[k] || String(k || 'not stated')

const CUR_WORDS = Object.freeze({
  CURRENT: null,
  DEGRADED_UPSTREAM_LATE: 'The newest session is a little late: the nightly update is still waiting on its inputs.',
  PRICE_HOLD: 'The newest session is held: its closing prices are not final yet. The last accepted values are shown.',
  BUILD_FAILED: 'The last nightly update failed its checks. The previous accepted values are shown.',
  STALE: 'These values are behind: the nightly update has not caught up. They are true as of their own day.',
})

/** Plain words for a failed read of CAP. `off` is the switched-off server (the 404 on the status read). */
export function capFailure(err, { which = 'series' } = {}) {
  const status = err?.status
  if (status === 401) return { state: 'signed_out', kind: 'error', retry: true, title: 'You are signed out, so the market cap history cannot be read. Sign in again.' }
  if (status === 402 || status === 403) return { state: 'plan', kind: 'locked', retry: false, title: 'The market cap history needs a plan with chart data.' }
  if (status === 404 && which === 'status') {
    return { state: 'off', kind: 'locked', retry: false, title: 'The market cap history is switched off for this server.',
      hint: 'The history is built and checked on the server, but it is not served to members yet. Nothing is wrong with your account.' }
  }
  if (status === 404) return { state: 'not_held', kind: 'empty', retry: false, title: null }
  if (status === 503) return { state: 'unavailable', kind: 'error', retry: true, title: 'The market cap history has no checked build to read just now.' }
  if (err?.timedOut) return { state: 'timeout', kind: 'error', retry: true, title: 'The market cap history did not answer within 30 seconds.' }
  return { state: 'error', kind: 'error', retry: true, title: 'The market cap history could not be read just now.' }
}

/** The series answer -> rows. null when the body is not the route's shape. */
export function capSeries(body) {
  if (!isObj(body) || !Array.isArray(body.points)) return null
  const points = body.points
    .filter((p) => Array.isArray(p) && isDay(p[0]) && typeof p[1] === 'number' && Number.isFinite(p[1]) && p[1] > 0)
    .map(([d, v]) => ({ d, v }))
    .sort((a, b) => a.d.localeCompare(b.d))
  const gaps = (Array.isArray(body.gaps) ? body.gaps : [])
    .filter((g) => isObj(g) && isDay(g.start) && isDay(g.end))
    .map((g) => ({ start: g.start, end: g.end, reason: String(g.reason || ''), days: Number.isFinite(g.n_days) ? g.n_days : null }))
  const structure = (Array.isArray(body.structure) ? body.structure : [])
    .filter((s) => isObj(s) && isDay(s.start))
    .map((s) => ({
      start: s.start, end: isDay(s.end) ? s.end : null, kind: String(s.kind || ''), reason: s.reason || null,
      tickers: [...new Set((Array.isArray(s.components) ? s.components : []).map((c) => (Array.isArray(c) ? c[1] : null)).filter(Boolean))],
    }))
  return { points, gaps, structure, currentness: isObj(body.currentness) ? body.currentness : null, listing: isObj(body.listing) ? body.listing : null,
    heldAs: typeof body.held_as === 'string' && body.held_as ? body.held_as : null }
}

/** The line: a gap run between two valued days lifts the pen, so a missing stretch is never drawn across. */
export function capLine(points, gaps, { max = 600 } = {}) {
  const out = []
  let gi = 0
  const sortedGaps = [...gaps].sort((a, b) => a.start.localeCompare(b.start))
  points.forEach((p, i) => {
    if (i > 0) {
      const prev = points[i - 1].d
      while (gi < sortedGaps.length && sortedGaps[gi].end < prev) gi += 1
      if (gi < sortedGaps.length && sortedGaps[gi].start > prev && sortedGaps[gi].start < p.d) out.push({ x: dayX(sortedGaps[gi].start), v: null })
    }
    out.push({ x: dayX(p.d), v: p.v })
  })
  return thinPoints(out, max)
}

/** The change over the span shown: first and last valued day. null with fewer than two. */
export function capChange(points) {
  if (!points || points.length < 2) return null
  const a = points[0]
  const b = points[points.length - 1]
  const pct = (b.v / a.v - 1) * 100
  return { from: a.d, to: b.d, pct, text: `${pct > 0 ? '+' : ''}${pct.toFixed(1)}%` }
}

/** Gap runs inside the span, longest first, grouped by reason: [{ reason, words, runs, days, newest }]. */
export function gapSummary(gaps) {
  const by = new Map()
  for (const g of gaps) {
    if (!by.has(g.reason)) by.set(g.reason, { reason: g.reason, words: gapWords(g.reason), runs: 0, days: 0, newest: g.end })
    const r = by.get(g.reason)
    r.runs += 1
    r.days += g.days || 0
    if (g.end > r.newest) r.newest = g.end
  }
  return [...by.values()].sort((a, b) => b.days - a.days || b.newest.localeCompare(a.newest))
}

/**
 * Everything the panel draws, from the three answers. States:
 *   ok        a line (or one valued day) to show
 *   no_value  the ticker is held but has no valued day in the span (every day is a gap): the gaps are said
 *   bad_shape the series answer is not the route's shape (drawn as a failed read)
 */
export function capRead({ series, latest, span = CAP_DEFAULT_SPAN } = {}) {
  const s = capSeries(series)
  if (!s) return { state: 'bad_shape' }
  const spanLabel = SPAN_LABELS[normCapSpan(span)]
  const chart = lineChart([{ key: 'cap', points: capLine(s.points, s.gaps) }])
  const last = s.points[s.points.length - 1] || null
  const lt = isObj(latest) ? latest : null
  const head = lt && typeof lt.company_market_cap === 'number' && isDay(lt.date)
    ? { value: lt.company_market_cap, date: lt.date, security: typeof lt.security_market_cap === 'number' ? lt.security_market_cap : null }
    : last ? { value: last.v, date: last.d, security: null } : null
  const headReason = lt && lt.company_market_cap == null && lt.reason ? gapWords(lt.reason) : null
  const sc = isObj(lt?.screener) && typeof lt.screener.market_cap === 'number' && isDay(lt.screener.as_of) ? lt.screener : null
  const cur = s.currentness
  const currentWords = cur ? (CUR_WORDS[cur.state] ?? null) : null
  const change = capChange(s.points)
  const words = chart
    ? `Market cap, daily, ${dayWords(chart.series[0].first ? s.points[0].d : '')} to ${dayWords(last.d)}: `
      + `low ${usdText(chart.series[0].low.v)}, high ${usdText(chart.series[0].high.v)}, ${sc ? 'last' : 'now'} ${usdText(last.v)}.`
      + (s.gaps.length ? ' The line breaks where a day has no proven value.' : '')
    : ''
  return {
    state: s.points.length ? 'ok' : 'no_value',
    spanLabel,
    head,
    headReason,
    // The Screener's figure, sent only when this history has no recent value. Beside the history, never in it.
    now: sc ? { value: sc.market_cap, date: sc.as_of } : null,
    change,
    chart,
    words,
    fromText: s.points.length ? dayWords(s.points[0].d) : '',
    toText: last ? dayWords(last.d) : '',
    rangeText: chart ? `${usdText(chart.min)} to ${usdText(chart.max)}` : '',
    gaps: gapSummary(s.gaps),
    structure: s.structure.slice(-6).reverse().map((r) => ({ ...r, words: kindWords(r.kind), reasonWords: r.reason ? gapWords(r.reason) : null })),
    structureCut: Math.max(0, s.structure.length - 6),
    currentness: cur ? { state: cur.state, words: currentWords, latest: cur.latest_valued_session || null, lag: cur.lag_sessions ?? null } : null,
    // A renamed company held at its checked values answers under its older symbol: that symbol's end is not this one's.
    heldAs: s.heldAs,
    listingEnd: !s.heldAs && s.listing && isDay(s.listing.end) ? s.listing.end : null,
    asOf: head ? head.date : null,
  }
}
