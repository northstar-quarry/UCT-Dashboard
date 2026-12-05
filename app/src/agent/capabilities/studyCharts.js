// Research-to-execution: `study.openCharts` — one NEW chart per row of a kept study result, each on that row's symbol and
// scrolled to that row's date ("…and open SPY charts at those dates").
//
// Its rows are ONLY ever a typed reference {from: <a study.run's `as`>, top} (compose.js, STUDY_ROWS from
// ./studyResults.js): the model never writes a symbol or a date here, so none can be invented. Once the reference is
// concrete it EXPANDS into the ordinary ops (widget.add + chart.setSymbol [+ chart.setTimeframe] + chart.goToDate per row),
// so placement, unlinking, compensation, receipts and Undo are exactly those of any "add charts" request — no second
// builder. `symbol` (optional) keeps only that symbol's rows; one the result does not hold is REFUSED, never charted.
//
// Its own module, apart from ./study.js: a module that reads an isolated kind may register only local-only capabilities
// (qa/modelIsolation.test.jsx), and this one is a write. Registered only by study.js's registerStudyCapabilities, and only while
// research-to-execution's OWN server gate is on (study.js EXEC_KIND in /config data_kinds, default off) as well as the
// armed-admin `study` gate, so the manifest of every other caller (an armed read-only study too) is unchanged.
import { registerCapability, isRef } from '../capabilities'
import { CHART_TIMEFRAMES } from './chart'
import { MAX_CHARTS_PER_REQUEST, chartRoomProblem } from './workspace'
import { STUDY_ROWS, studyRowsOf, hasStudyResult } from './studyResults'

const TICKER = /^[A-Z][A-Z0-9.-]{0,9}$/
const DAY = /^\d{4}-\d{2}-\d{2}$/
const up = (s) => (typeof s === 'string' ? s.trim().toUpperCase() : '')
const notIn = (sym) => `“${sym}” isn't in that study's results, so I didn't open any charts`
const NOT_A_REF = 'the rows must come from a study result ({"from": "<the study\'s as>", "top": N}) — I only open charts at dates a study gave'

/** The rows to chart: the resolved rows, filtered to `symbol` when given, de-duplicated. → { rows } | { error } */
export function rowsToChart(rows, symbol) {
  const want = symbol == null ? null : up(symbol)
  if (want != null && !TICKER.test(want)) return { error: `“${symbol}” doesn't look like a ticker` }
  const seen = new Set()
  const out = []
  for (const r of rows || []) {
    if (want != null && r?.symbol !== want) continue
    const k = `${r?.symbol}|${r?.date}`
    if (seen.has(k)) continue
    seen.add(k)
    out.push(r)
  }
  if (want != null && !out.length) return { error: notIn(want) }
  if (!out.length) return { error: 'that study has no results to open charts for' }
  if (out.some(r => !r?.date || !DAY.test(r.date))) return { error: "that study's results have no dates to open charts at — its symbols can be charted with widget.addCharts" }
  if (out.some(r => !r?.symbol || !TICKER.test(r.symbol))) return { error: "that study's results don't say which symbol to chart — ask for a study of one symbol, or one that lists symbols" }
  if (out.length > MAX_CHARTS_PER_REQUEST) return { error: `that's more than ${MAX_CHARTS_PER_REQUEST} charts at once — ask for fewer` }
  return { rows: out }
}

/** Registered by study.js ONLY while research-to-execution is served (its own server gate, study.js EXEC_KIND);
 *  `isArmed` (study.js studyExecArmed) is re-read at request time, so a gate switched off later offers it nowhere. */
export function registerStudyCharts(isArmed = () => false) {
  return registerCapability({
    name: 'study.openCharts',           // a LITERAL: the capability census reads it
    target: 'workspace',
    surfaces: ['charts'],
    available: (ctx) => ctx.surface === 'charts' && isArmed() === true,
    summary: "Open one NEW chart per row of a study's result, each on that row's symbol and scrolled to that row's date (e.g. each time an event happened). Existing widgets are never changed.",
    hints: 'target = the ref of the workspace entry. rows = {from, top}: from = the "as" you gave a study.run (in this request or earlier; "lastStudy" = the last study run here), '
      + `top = how many of its rows, in its order (at most ${MAX_CHARTS_PER_REQUEST}). symbol = only that symbol's rows (null = every row). `
      + 'timeframe: 1|5|15|30|60|D|W|M or null. You never see the study\'s values: never type a symbol or a date from it — the reference carries them.',
    args: {
      type: 'object',
      properties: {
        rows: { type: 'object', properties: { from: { type: 'string' }, top: { type: ['integer', 'null'] } }, required: ['from', 'top'], additionalProperties: false },
        symbol: { type: ['string', 'null'] },
        timeframe: { type: ['string', 'null'], enum: [...CHART_TIMEFRAMES, null] },
      },
      required: ['rows', 'symbol', 'timeframe'], additionalProperties: false,
    },
    inputs: { rows: STUDY_ROWS },
    v1Only: true,
    carriesProvenance: true,            // AUDIT-2 L1: its charts are saved flagged (studyProvenance → opts.studyTag + ledger)                       // AUDIT-1 Q5: never offered or run by planner v2 (steps.js offeredInV2 / v1OnlyProblem)
    shape: '{"rows":{"from":"events","top":5},"symbol":null,"timeframe":"D"}',
    // Planned only while `rows` is a pending reference (the proposal). The rows the member was shown are checked here
    // when they are already kept (a study answered earlier in this request, or in an earlier one).
    check(st, { rows, symbol, timeframe }, env) {
      if (!isRef(rows)) return `I didn't open any charts: ${NOT_A_REF}.`
      if (timeframe != null && !CHART_TIMEFRAMES.includes(timeframe)) return `“${timeframe}” is not a timeframe UCT charts.`
      if (rows.top != null && (rows.top < 1 || rows.top > MAX_CHARTS_PER_REQUEST)) return `Say how many charts to open (1 to ${MAX_CHARTS_PER_REQUEST}).`
      if (hasStudyResult(rows.from)) {
        const r = rowsToChart((studyRowsOf(rows.from) || []).slice(0, rows.top ?? undefined), symbol)
        if (r.error) return `${r.error.charAt(0).toUpperCase()}${r.error.slice(1)}.`
        return chartRoomProblem(st, env?.target, r.rows.length)
      }
      return chartRoomProblem(st, env?.target, rows.top ?? 1)
    },
    confirmIf: () => true,
    apply: (st, args) => ({ ...st, pendingCharts: [...(st.pendingCharts || []), args] }),
    describe(b, a) {
      const added = (a.pendingCharts || []).slice((b.pendingCharts || []).length)
      if (!added.length) return null
      const { rows, symbol } = added[0]
      const n = isRef(rows) ? rows.top : null
      return `Open ${n != null ? `up to ${n}` : 'the'} chart${n === 1 ? '' : 's'}, one per row of your study's results${symbol ? ` for ${up(symbol)}` : ''}, each at that row's date — each on its own symbol, not linked; nothing existing moves`
    },
    expand(args, { key, asked }) {
      // ⛔ only rows a reference resolved (compose.resolveRefs records what was asked): a literal list is never charted
      if (!asked || !('rows' in asked) || !Array.isArray(args.rows)) return { error: NOT_A_REF }
      const r = rowsToChart(args.rows, args.symbol)
      if (r.error) return { error: r.error }
      const tf = args.timeframe || null
      const alias = (i) => `sc${key}x${i + 1}`
      const ops = []
      r.rows.forEach((_, i) => ops.push({ action: 'widget.add', target: 'workspace', args: { type: 'chart', as: alias(i) } }))
      r.rows.forEach((row, i) => ops.push({ action: 'chart.setSymbol', target: alias(i), args: { symbol: row.symbol } }))
      if (tf) r.rows.forEach((_, i) => ops.push({ action: 'chart.setTimeframe', target: alias(i), args: { timeframe: tf } }))
      r.rows.forEach((row, i) => ops.push({ action: 'chart.goToDate', target: alias(i), args: { date: row.date } }))
      // the receipt names NO symbol and NO date: they came from a model-isolated result, and a receipt is replayed to the
      // model (v1 history, v2 step result). The charts themselves show the member each one.
      const n = r.rows.length
      return {
        ops,
        proposal: `Open ${n} chart${n === 1 ? '' : 's'}, one per row of your study's results, each at that row's date — each on its own symbol, not linked; nothing existing moves`,
        line: `Opened ${n} chart${n === 1 ? '' : 's'}, one per row of your study's results, each at that row's date`,
      }
    },
  })
}
