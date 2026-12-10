// CIQ's pure half (2026-11-28; v6.11 port 2026-12-08): Chart IQ's read of one daily chart, in words and lists. No React.
//
// GET /api/chart-iq/{SYM}?engine=v6 (api/routers/chart_iq.py; the engine is api/services/chart_iq/v6). The URL is the chart's
// own SWR key (hooks/useChartIq.chartIqKey on the daily timeframe), so the Terminal panel and the chart's Chart IQ toggle
// share ONE cached read: opening `NVDA CIQ` after the chart (or the chart after the panel) asks the server nothing.
//
// What the panel lists, each from the chart's own pure helpers (components/chart/chartIq/chartIqPlan.js), never restated:
//   - the one-line read (readLine: the engine's read_line) and the now chip (nowChip: base anatomy, Kell cycle, today's candle)
//   - the Focus marks (focusMarks: the current base + its pivot, the plan's trigger and structure stop, the nearest
//     resistance and support, the near unfilled gaps), each in the engine's hover words
//   - the context strip (ChartIqContextStrip.contextItems: RS, RS line, group rank, earnings, ADR, stretch, $Vol)
//   - the fact row (ChartIqFactsRow.factItems: trend template, 30-week stage, tightness, short history; r19 B1)
//   - the plan card (planRows: "The chart's levels" at the member's own risk %, kept on this device)
//
// Gates, read per call on the server: CHART_IQ_ENABLED (unset: 404 for everyone) and CHART_IQ_MEMBERS_ENABLED
// (paid members too; without it only admins). The sign-in payload carries the same answer (`chartIqEnabled`,
// api/routers/auth.py::_chart_iq_flag), so the panel says "switched off" without asking the route at all.
// 402: not a paid plan. 404 once allowed: the engine could not read this chart (too little daily history, no
// recent trading). 503: the engine is busy; the chart's fetch policy (chartIqRetry) asks again on its own.
//
// ⛔ EDUCATION ONLY: automated pattern recognition, not advice. The panel says so, as the chart does.
// ⛔ No odds, no win rates, no score. Never "EP": every label goes through scrubEP / displayLabel.
// ⛔ A mark the engine gave no price is listed by its words, never drawn at 0.
import { chartIqKey } from '../../../hooks/useChartIq'
import { contextItems } from '../../../components/chart/chartIq/ChartIqContextStrip'
import { factItems } from '../../../components/chart/chartIq/ChartIqFactsRow'
import {
  defaultAreas, displayLabel, focusMarks, loadRisk, nearPrice, nowChip, planRows, readLine, scrubEP,
} from '../../../components/chart/chartIq/chartIqPlan'

export const CIQ_CODE = 'CIQ'
export const CIQ_WHAT = 'Chart IQ'
export const CIQ_SOURCE = "UCT Chart IQ (pattern recognition over UCT's stored daily bars)"
/** The Terminal reads the daily chart: the chart's own key on 'D', so both share one cached read. */
export const CIQ_TF = 'D'
export const ciqUrl = (sym, engine) => chartIqKey(String(sym || '').trim().toUpperCase(), CIQ_TF, true, engine)

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null)
const isDay = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s)

/** Plain words for a failed read. */
export function ciqFailure(err) {
  const status = err?.status
  if (status === 401) return { state: 'signed_out', kind: 'error', retry: true, title: 'You are signed out, so Chart IQ cannot read this chart. Sign in again.' }
  if (status === 402 || status === 403) return { state: 'plan', kind: 'locked', retry: false, title: 'Chart IQ needs a paid plan.' }
  if (status === 404) {
    return { state: 'no_read', kind: 'empty', retry: false, title: 'Chart IQ has no read for this symbol.',
      hint: 'It reads about six months of daily bars or more, and only a symbol still trading. A fund or a stock with a short or stale history has none.' }
  }
  if (status === 503) return { state: 'busy', kind: 'error', retry: true, title: 'Chart IQ is still reading this chart.', hint: 'A first read can take up to 25 seconds. Retry in a moment.' }
  if (err?.timedOut) return { state: 'timeout', kind: 'error', retry: true, title: 'Chart IQ did not answer within 30 seconds.' }
  return { state: 'error', kind: 'error', retry: true, title: 'Chart IQ could not read this chart just now.' }
}

const SIDE = { support: 'Support', resistance: 'Resistance', pivot: 'Pivot' }
const sideOf = (m) => (m.area === 'gap' ? 'Gap' : m.area === 'pattern' && m.type !== 'pivot' ? 'Pattern' : SIDE[m.role] || 'Level')

/** The Focus view's marks (the chart's focusMarks at the default switches), as rows: [{ key, side, title, note, tag }].
 *  Highest price first; a mark with no single price (the base's box) leads, by its words. `tag` names the plan's trigger
 *  or structure stop when the mark is one. */
export function ciqFocus(payload) {
  const plan = isObj(payload?.plan) ? payload.plan : null
  const trig = plan?.trigger?.mark_id || null
  const stops = new Set((Array.isArray(plan?.stops) ? plan.stops : []).filter((s) => s && s.kind === 'structure' && s.mark_id).map((s) => s.mark_id))
  const rows = focusMarks(payload, defaultAreas()).map((m, i) => {
    const hover = isObj(m.hover) ? m.hover : {}
    const p = nearPrice(m)
    return {
      key: String(m.id || i),
      side: sideOf(m),
      title: scrubEP(str(hover.title) || displayLabel(m)),
      note: str(hover.text) ? scrubEP(hover.text) : null,
      tag: m.id === trig ? 'trigger' : stops.has(m.id) ? 'structure stop' : null,
      price: typeof p === 'number' && Number.isFinite(p) ? p : null,
      order: i,
    }
  })
  rows.sort((a, b) => (a.price == null ? -Infinity : -a.price) - (b.price == null ? -Infinity : -b.price) || a.order - b.order)
  return rows.map(({ price: _p, order: _o, ...r }) => r)
}

/** "The chart's levels" (the plan card) at the member's own risk %: { title, none, rows: [{ k, v, note, warn }], foot },
 *  or null when the payload carries no plan (a v4/v5 compare, an older cached read). */
export function ciqPlan(payload, riskPct = loadRisk()) {
  if (!isObj(payload?.plan)) return null
  const card = planRows(payload.plan, riskPct)
  return { ...card, none: card.none ? scrubEP(card.none) : null, rows: card.rows.map((r) => ({ ...r, note: r.note ? scrubEP(r.note) : null })) }
}

/** The answer -> what the panel draws. `bad_shape` for an answer that is not the route's; `other_engine` for an admin's
 *  v4/v5 comparison (`?ciq=v5`), which this panel does not read. */
export function ciqRead(body, { riskPct } = {}) {
  if (!isObj(body) || !isDay(body.asof)) return { state: 'bad_shape' }
  if (body.engine !== 'v6') return { state: 'other_engine', engine: str(body.engine) }
  return {
    state: 'ok',
    ticker: str(body.ticker),
    asof: body.asof,
    readLine: scrubEP(readLine(body)) || null,
    trend: str(body.trend_state?.label),
    now: nowChip(body) || null,
    context: contextItems(body).map((i, k) => ({ key: i.key || String(k), text: i.text })),
    facts: factItems(body).map((i, k) => ({ key: i.key || String(k), text: i.text })),
    focus: ciqFocus(body),
    plan: ciqPlan(body, riskPct),
    version: str(body.version),
  }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** '2026-10-30' -> 'Oct 30, 2026 close' (every read is built from a finished session). */
export function closeWords(asof) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(asof || '')
  return m ? `${MONTHS[+m[2] - 1]} ${+m[3]}, ${m[1]} close` : ''
}
