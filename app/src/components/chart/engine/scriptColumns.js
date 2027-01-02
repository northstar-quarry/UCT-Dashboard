// app/src/components/chart/engine/scriptColumns.js
//
// ⭐⭐ THE SCRIPT LANE'S COLUMNS (2026-11-29): a `compute.kind === 'script'` document's JavaScript, run in the QuickJS
// sandbox (`jsLane/jsSandbox.js`) over the chart's bars, memoised, and handed to the chart as ordinary columns.
//
//   * ASYNC LIKE THE RUNTIME LANE: the first ask on a (document, bars, inputs, data) key starts the run and answers `{}`
//     (computing: `scriptRunPendingOf`); when the run lands the chart is told to repaint (`notifyColumnsLanded`, the
//     generation `StockChart` already listens to), and the next ask reads the columns.
//   * ⛔ ITS DATA IS THE FORMULA LANE'S, NEVER ITS OWN. Each vocabulary read a script declares (`compute.data`) is
//     computed by `computeFor` as an ordinary formula document reading `sym(<id>, close)`, so the vouch, the
//     point-in-time placement and every withheld bar are exactly the formula lane's. Those columns are part of the memo
//     key: a supply that lands later is a new key and the script runs again on the landed values.
//   * ⭐⭐ (2026-11-30, gap #1) ITS OTHER SYMBOLS AND HIGHER TIMEFRAMES ARE THE FORMULA LANE'S TOO (`readSupply`). The
//     declaration (`compute.symbols` / `compute.timeframes`, `jsLane/scriptReads.js`) is decided BEFORE the run: refused
//     as a whole by name (over the fetch budget, a spelling the store cannot hold, a timeframe it does not read), each
//     symbol's bars decided by `resolveFormulaSymbols` (still loading: the script is computing, never run on a hole; a
//     settled refusal: every output, by its name). Each read the script then asks for is one ordinary formula document
//     (`sym('SPY', close)`, `tf(close, 'W')`, `sym('XLK', tf(close, 'W'))`) computed by `computeFor` on these bars, so
//     its values ARE the formula lane's (alignment by session, the last CLOSED period, never forward-filled).
//   * ⛔ A FAILED RUN IS NAMED ON EVERY OUTPUT (`withColumnErrors`: `script:syntax`, `script:runtime`, `script:deadline`,
//     ...), with the sandbox's own message; nothing is drawn from it.
import { withColumnErrors, columnErrors, otherSymbolReport, withOtherSymbolReport } from './astColumns.js'
import { notifyColumnsLanded } from './serverCompute.js'
import { scriptHasReads, scriptReadsOf, scriptReadRefusal, readDefinition, parseReadKey, scriptDocumentAt, SCRIPT_DAILY_READ } from './jsLane/scriptReads.js'
import { isBelowADay, DAILY_READ_NO_DAILY_BARS, isoDay, tfBucket } from './ast/interpret'
import { minuteIntrabarColumn, minutesHeldNote, scriptMinuteSupply } from './scriptIntrabars.js'
import { lowerTfSourceOf } from './lowerTf.js'
import { MONTHS_FROM_WEEKS, MONTHS_FROM_DAY, monthsFromWeeksSentence, monthsFromDaySentence } from './monthsOnWeeks.js'
export { MONTHS_FROM_WEEKS, MONTHS_FROM_DAY }
import { barTimeMs, scriptTicker } from './jsLane/packBars.js'
import { resolveFormulaSymbols, otherSymbolPending, otherSymbolsSignature, scriptDataReadsOf, storeTickerOf, OTHER_SYMBOL_REFUSAL } from './otherSymbols.js'
import { formulaDataReadOf } from './ast/parse.js'
import { financialChartsOf, financialReadOf, financialTimeframeCode, FINANCIAL_KEY } from './pineFinancial.js'
import { OPTIONS_READ, OPTIONS_NOW_KEY, OPTIONS_FIELD, optionsNowColumn } from './jsLane/optionsNow.js'
import { PICTURE_READS, nowKey, pictureStamp } from './jsLane/pictures.js'
import { SOURCE_STATUS } from './secondaryBars.js'
import { emptyWhyOf } from './emptyWhy.js'
import { scriptColumnKeysOf, scriptObjectsPayload } from './jsLane/scriptDrawings.js'
import DRAWING_BOUNDS from './jsLane/drawingBounds.json'
import { withRuntimeObjects } from './runtime/runtimeObjects.js'
import { dailyDataTree } from './dailyReadSupply.js'
import { portReadsOf, dataFieldKey, DEEPVUE_READ_FIELDS } from './jsLane/deepvueReads.js'
import { scriptWindowOf, onChartBars, withScriptReach } from './jsLane/scriptWindow.js'
import { scriptUsesOf, definitionOfUse, keyOfUse, nameOfUse, isProgramCopy, columnOfUse, settingsOfUse } from './jsLane/scriptUses.js'
import { SCRIPT_MAX_BARS, SCRIPT_PAGE_BARS, limitsFor, TICK_STEPS } from './jsLane/scriptLimits.js'
import { HOST_PENDING_KEY, realignOnTime, isHostLanePending } from './hostLaneAsync.js'

export const SCRIPT_COMPUTING_SENTENCE = 'UCT is running this script on this chart; it is drawn when that finishes'
export const SCRIPT_SANDBOX_FAILED_GUARD = 'script:sandbox-unavailable'
const MEMO_MAX = 64
const memo = new Map()          // key -> {state: 'pending'|'done', columns?, error?}
let _sandbox = null             // the loaded QuickJS module, once it is
// ⛔ THE SANDBOX IS INSTALLED, NEVER IMPORTED (2026-11-29): this module is in the registry's graph, which a worker built as
// one file also imports, and the sandbox's own `import()` cannot be split there. The main thread installs it
// (`jsLane/install.js`); in a host that never did, a script document is refused by name.
let _install = null             // {load} -> a promise of {Q, run, ScriptLaneError}; {client, pack} the background worker
/** ⭐⭐ (2026-12-12) the background worker, where the host installed one and it still starts: a run then reads every bar the
 *  chart loads and never freezes it. Without one (a test, a browser that cannot start it) a run is the page's. */
const workerClient = () => (_install && _install.client && _install.client.usable() ? _install.client : null)
// ⭐⭐ (2026-12-22) A SANDBOX THAT CANNOT LOAD ENDS IN ITS REFUSAL, in a bounded number of asks, and a later load clears it.
//  · the worker answering `unavailable` is asked again at most SANDBOX_WORKER_TRIES times for one run; then that run is the
//    page's, whatever the worker client says of itself (its own count of lost workers is not this lane's bound);
//  · the page's load is tried once more after SANDBOX_RETRY_MS, then the run is refused (`script:sandbox-unavailable`,
//    said to the member by `jsLane/scriptStops.js`);
//  · a load that succeeds later (another chart's run, `warmScriptLane`) drops every refusal it made, and the chart asks again.
export const SANDBOX_WORKER_TRIES = 2
export const SANDBOX_RETRY_MS = 1500
const workerLost = new Map()       // memo key -> times the worker answered `unavailable` for that run
let _loadFailures = 0              // page loads that failed in a row
function sandboxLoaded(S) {
  _sandbox = S                     // (loaded once, it is never loaded again: the failure count no longer matters)
  let dropped = false
  for (const [k, e] of memo) if (e.error && e.error.code === SCRIPT_SANDBOX_FAILED_GUARD) { memo.delete(k); dropped = true }
  return dropped
}
export function installScriptSandbox(install) { _install = install && typeof install.load === 'function' ? install : null }
/** The bars a run on the page reads. ⭐ (2026-12-20) a host with no frame to keep (the rig's node oracle) installs
 *  `maxBars` and reads as deep as the worker does; the member's page keeps `SCRIPT_PAGE_BARS`.
 *  ⚰️ The oracle ran a backtest on the newest 5,000 bars (124 trades) while the member's chart, in the worker, ran all
 *  11,781 (287): the graders were told of a gap no member saw. */
const pageBars = () => (_install && Number.isInteger(_install.maxBars) && _install.maxBars > 0
  ? Math.min(_install.maxBars, SCRIPT_MAX_BARS) : SCRIPT_PAGE_BARS)

function hashText(s) {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) }
  return (h >>> 0).toString(36)
}
function barsKey(bars) {
  const n = bars.length
  if (!n) return '0'
  const a = bars[0]; const z = bars[n - 1]
  return `${n}|${a.t}|${z.t}|${z.o}|${z.h}|${z.l}|${z.c}|${z.v}`
}
function columnKey(cols) {
  let s = ''
  for (const [k, col] of Object.entries(cols)) {
    if (!Array.isArray(col)) { s += `${k}:p${pictureStamp(col)};`; continue }   // (2026-12-31) a list as it stands now
    let h = 0
    for (let i = 0; i < col.length; i++) { const v = col[i]; h = (Math.imul(h, 31) + (Number.isFinite(v) ? Math.round(v * 1e6) : -1)) | 0 }
    s += `${k}:${h};`
  }
  return s
}

/** The ordinary one-plot formula document of one declared data read, `sym(<id>, close)`, in the shape the member path
 *  builds (`applyPatch`): its vouch (a vocabulary read; the member's own series is decided as a formula's is) and masks. */
// ⭐⭐ (2026-12-04, capability matrix A1936 / A2679) E1: BELOW A DAY A DATA READ IS READ INSIDE A DAILY READ, exactly as
// the door makes a formula's (`tf(sym(<id>, close), 'D')`, the last FINISHED day on each bar). Read at the chart's
// minutes, the chart asked `/api/bars/<id>?tf=60`, the server answered DAILY rows, and the exact time join matched
// none: the indicator drew nothing (coverage 0/1982). Its daily bars come from `dailyReadSupply.js::treesOf`.
export function dataReadDefinition(def, id, daily = false, field = 'close') {
  if (field !== 'close') {
    // (2026-12-22) a breadth read's other prices, read exactly as its close is (a ported Deepvue program's `.open`, `.high`, `.low`)
    const d = dataReadDefinition(def, id, daily)
    const leaf = { type: 'sym', value: id, args: [{ type: 'series', name: field }] }
    return { ...d, id: `${d.id}:${field}`, compute: { ...d.compute, fn: `${d.compute.fn}:${field}`,
      ast: daily ? { ...d.compute.ast, args: [leaf] } : leaf } }
  }
  const read = { type: 'sym', value: id, args: [{ type: 'series', name: 'close' }] }
  const tree = daily ? dailyDataTree(id) : read
  return { schemaVersion: 1, id: `__script-data:${def && def.id}:${id}${daily ? ':D' : ''}`, version: 1,
    compute: { kind: 'ast', fn: `script-data:${id}${daily ? ':D' : ''}`, rev: 1, ast: tree },
    meta: { name: id, formulaDataReads: [id] }, placement: { target: 'pane', pane: { height: 0.15 } }, inputs: [],
    plots: [{ key: 'v', label: id, style: 'line', role: 'primary' }] }
}

// ⭐⭐ (2026-12-13, failure study breadth-025) ONE READ WITH NO DATA NEVER BLANKS THE WHOLE SCRIPT. `ECON:UST10Y` held no
// bars on a chart, the run was refused by that read's name, and the copper/gold line beside it, which never reads it, drew
// nothing either. A declared read (a UCT data read or another symbol) whose bars are SETTLED as absent (the fetch answered
// no data, or failed) is handed to the script as a column of blanks (`null` on every bar: the prelude's "cannot be
// computed"), and the strip names it (`withOtherSymbolReport` -> `nativeRegistry.externalReadNotices`). A read still
// loading still waits; a read refused for any other reason (a plan, a spelling) still refuses the run.
// ⭐⭐ (2026-12-22, scoring run X056) AND A READ NOT SERVED ON THIS CHART'S TIMEFRAME is the same: COST weekly drew nothing,
// its whole pane included, because the earnings read one marker used was served on a daily chart only. It is blank, and
// the strip says it is not served on this timeframe. ⛔ On the chart only: an alert or a scan has no strip to say it on,
// so the server lane keeps refusing such a read by name (`ast_data_supply.lane_refusal`).
// ⭐⭐ (2026-12-31, "days until the next fed meeting, options expiration and earnings" opened on SPY) AND A COMPANY FIGURE UCT
// HOLDS NONE OF for this symbol (a fund files none) is the same: the Fed row and the expiration row were lost with it. It is
// a settled answer, never a wait. ⛔ On the chart only, for the reason above.
const NO_DATA_STATUSES = new Set([SOURCE_STATUS.NO_DATA, SOURCE_STATUS.ERROR])

/** Is this settled refusal of `ticker` a read whose bars simply are not there (`NO_DATA_STATUSES`)? */
function hasNoData(ticker, code, ctx) {
  if (code === OTHER_SYMBOL_REFUSAL.FINANCIAL_NONE) return true
  if (code !== OTHER_SYMBOL_REFUSAL.NO_BARS) return false
  const secondary = ctx && ctx.secondary
  const entry = secondary && typeof secondary.get === 'function' ? secondary.get(storeTickerOf(ticker)) : null
  return !!(entry && NO_DATA_STATUSES.has(String(entry.status || '')))
}

/** A read's short name (`10Y Treasury Constant Maturity Yield`) and its ticker, else the ticker. */
function readName(ticker) {
  const words = readWords(ticker)
  return words ? `${words} (\`${ticker}\`)` : `\`${ticker}\``
}
function readWords(ticker) {
  const read = formulaDataReadOf(ticker)
  return read && typeof read.words === 'string' ? read.words.split(/\s\(|,\s/)[0].trim() : ''
}

/** ⭐ (2026-12-31) What a member calls this read: UCT's own data by its words alone (`EV-FDK-D0` is a code no member typed), any
 *  other symbol by the ticker they know, with its words when it has some. */
export function readLabel(ticker) {
  const words = readWords(ticker)
  if (!words) return ticker
  return /^EV-/.test(ticker) ? words : `${words} (${ticker})`
}

/** ⭐ (2026-12-31) The declared reads that arrived and hold no value on any of these bars. ⚰️ The McClellan index's pane was blank
 *  with nothing said: its series was served, and none of its values fell on the chart's dates. */
export function readsWithoutValues(tickers, data) {
  return (Array.isArray(tickers) ? tickers : []).filter((t) => {
    const col = data && Object.hasOwn(data, t) ? data[t] : null
    return !!col && typeof col !== 'string' && col.length > 0 && Array.prototype.every.call(col, (v) => v == null || Number.isNaN(v))
  })
}

/** The member's words for a series with no value on this chart's dates (`readsWithoutValues`). */
export const emptyReadSentence = (ticker) => `${readName(ticker)} has no value on any bar of this chart, so it is left blank; the rest of `
  + 'this indicator still draws'

/**
 * ⭐ (2026-12-31) Did asking for this read FAIL, rather than answer that there is none? `secondaryBars` asks again on its own, and
 * a symbol nobody has opened yet answers exactly so while the server collects it. ⚰️ "UCT holds no data for SOXX" was said over a
 * drawn SOXX line: its first answer was that failure, and the bars came seconds later.
 */
export function readNotArrived(ticker, ctx) {
  const secondary = ctx && ctx.secondary
  const entry = secondary && typeof secondary.get === 'function' ? secondary.get(storeTickerOf(ticker)) : null
  return !!entry && entry.status === SOURCE_STATUS.ERROR
}

/** Why `ticker` reads empty on this chart: the server's own reason (`emptyWhy.js`), that it has not arrived, else ''. */
export function noDataWhyOf(ticker, ctx) {
  const secondary = ctx && ctx.secondary
  const why = emptyWhyOf(secondary && typeof secondary.get === 'function' ? secondary.get(storeTickerOf(ticker)) : null)
  if (why || !readNotArrived(ticker, ctx)) return why
  return `${readName(ticker)} has not arrived yet and is being asked for again`
}

/** The member's words for a read with no data: the server's own reason when it gave one (`why`), else that it has none. */
export function missingReadSentence(ticker, why = '') {
  if (why) return `${why}. It is left blank; the rest of this indicator still draws`
  return `${readName(ticker)} has no data here, so it is left blank; the rest of this indicator still draws`
}

/** The settled refusals that are about this chart's timeframe alone. */
const NOT_ON_THIS_TIMEFRAME = new Set([OTHER_SYMBOL_REFUSAL.FINANCIAL_TIMEFRAME, OTHER_SYMBOL_REFUSAL.EVENT_TIMEFRAME])
/** The move across a report, UCT's own read of what `bar.earnings().gap` is on a daily chart. */
const EARNINGS_GAP_READ = 'EV-FRG-D0'
const CHART_WORDS = { D: 'daily', W: 'weekly', M: 'monthly' }

/** The member's words for a read this chart's timeframe does not serve, naming the charts that do. */
export function timeframeReadSentence(ticker, tf) {
  const here = CHART_WORDS[financialTimeframeCode(tf)]
  const on = financialChartsOf(financialReadOf(ticker)).map((c) => CHART_WORDS[c])
  const list = on.length > 1 ? `${on.slice(0, -1).join(', ')} and ${on[on.length - 1]}` : on[0]
  return `${readName(ticker)} is not served on ${here ? `a ${here} chart` : 'this timeframe'} (${list} charts only), so it `
    + 'is left blank; the rest of this indicator still draws'
}

/** Is this a reading of now (the options picture, or a list of `jsLane/pictures.js`)? Never placed on past bars, on any timeframe. */
const readsNow = (id) => id === OPTIONS_READ || Object.hasOwn(PICTURE_READS, id)

/** The every-report read, and the key its reports' own sessions are handed under on a chart below a day (`prelude.js`: EARN). */
const EVERY_REPORT_READ = 'EV-FRD-D0'
export const REPORTS_KEY = `${EVERY_REPORT_READ}|reports`
const DATE = /^\d{4}-\d{2}-\d{2}$/

/** ⭐⭐ (2026-12-31) The session each held earnings report became known in, and the report's own date: `{known, on}`, oldest first.
 *  Below a day the read itself is the last finished day's, so `bar.earnings()` places the report by these instead. Server twin:
 *  `door_chart_reads.report_sessions`. */
export function reportSessions(ctx) {
  const entry = ctx && ctx.secondary && typeof ctx.secondary.get === 'function' ? ctx.secondary.get(FINANCIAL_KEY) : null
  const field = entry && entry.financial && entry.financial.fields ? entry.financial.fields['UCT_EARNINGS_DAYS_SINCE:D'] : null
  const points = (field && field.state === 'ok' && Array.isArray(field.points) ? field.points : [])
    .filter((p) => p && DATE.test(p.knownFrom) && DATE.test(p.periodEnd))
    .sort((a, b) => (a.knownFrom < b.knownFrom ? -1 : a.knownFrom > b.knownFrom ? 1 : 0))
  return { known: points.map((p) => p.knownFrom), on: points.map((p) => p.periodEnd) }
}

/** The reading of now held for this chart's symbol: `{now, value}`, or null while it is on its way. `now` null: UCT has none. */
function nowHeld(ctx, fieldKey) {
  const secondary = ctx && ctx.secondary && typeof ctx.secondary.get === 'function' ? ctx.secondary : null
  const entry = secondary ? secondary.get(FINANCIAL_KEY) : null
  if (secondary && (!entry || entry.status === 'loading' || entry.status === 'pending')) return null
  const doc = entry && entry.status === 'available' ? entry.financial : null
  const ours = doc && ctx.symbol && typeof ctx.symbol.ticker === 'string' ? storeTickerOf(doc.symbol) === storeTickerOf(ctx.symbol.ticker) : !!doc
  if (doc && !ours) return null                              // another symbol's answer: this chart just switched
  const field = doc && doc.fields ? doc.fields[fieldKey] : null
  const now = field && field.state === 'ok' && field.now ? field.now : null
  return { now, value: now && field.points && field.points[0] && Number.isFinite(field.points[0].v) ? field.points[0].v : null }
}

/**
 * The script document's declared data reads as columns on these bars, through the formula lane (`computeFor`):
 * `{columns: {id: (number|null)[]}}`, `{pending: true}` or `{refused: {guard, message}}`.
 * ⭐⭐ (2026-12-01) ⛔ NEVER A COLUMN OF BLANKS IN PLACE OF A READ. Each read is the formula lane's `sym(<id>, close)`: a
 * read that lane refuses on this chart (a financial figure on a chart below a day, the member's own series on another
 * member's chart or below a day, a read the vocabulary serves on other charts only) refuses the RUN by the lane's own
 * name and sentence; a read still gathering (its document or bars not in hand) holds the run, as a declared symbol's
 * bars do. ⚰️ Before: either became a column of nulls, and the script drew on it as if UCT knew nothing.
 */
function dataColumns(def, bars, ctx, computeFor) {
  const ids = scriptDataReadsOf(def)
  if (!ids.length) return { columns: {}, missing: [] }
  const daily = isBelowADay(ctx && ctx.tf)
  // no daily bars handed below a day: refused by name, as a script's own 'D' read is (`readsDecision`); the formula lane
  // is never computed without them (the binder waits), and computed so it would answer a column of blanks
  if (daily && !(ctx && ctx.dailyFrame) && ids.some((id) => !readsNow(id))) {
    return { refused: { guard: DAILY_READ_NO_DAILY_BARS, message: `This indicator reads \`${ids[0]}\`, a daily series read as the last finished day on each bar of a chart below a day, and this view holds no daily bars beside the chart's, so it is not computed` } }
  }
  const out = {}
  const missing = []
  const unserved = {}                                        // of those, the ones this timeframe does not serve: id -> code
  const breadth = Object.values(portReadsOf(def) || {})
  const reads = ids.flatMap((id) => (breadth.includes(id) ? DEEPVUE_READ_FIELDS : ['close']).map((field) => [id, field]))
  for (const [id, field] of reads) {
    if (missing.includes(id)) continue                       // settled as absent: blank, once
    if (readsNow(id)) {
      const got = nowHeld(ctx, id === OPTIONS_READ ? OPTIONS_FIELD : PICTURE_READS[id])
      if (got === null) return { pending: true }
      out[id] = bars.map((_, i) => (got.value !== null && i === bars.length - 1 ? got.value : null))
      if (id === OPTIONS_READ) out[OPTIONS_NOW_KEY] = optionsNowColumn(got.now, bars.length)
      else out[nowKey(id)] = got.now
      if (!got.now) missing.push(id)
      continue
    }
    const cols = computeFor(dataReadDefinition(def, id, daily, field), bars, {}, { ...(ctx || {}), hostPane: undefined }) || {}
    const report = otherSymbolReport(cols)
    const rows = report && Array.isArray(report.refused) ? report.refused : []
    const settled = rows.find((r) => !otherSymbolPending(r))
    const offTimeframe = settled !== undefined && NOT_ON_THIS_TIMEFRAME.has(settled.code)
    if (offTimeframe || (settled !== undefined && hasNoData(id, settled.code, ctx))) {   // blank, named, never the whole run
      out[id] = new Array(bars.length).fill(null)
      missing.push(id)
      if (offTimeframe) unserved[id] = settled.code
      continue
    }
    const err = columnErrors(cols).v
    if (err) return { refused: { guard: err.guard || 'script:runtime', message: err.message || `the data read ${id} could not be computed` } }
    if (settled !== undefined) {           // a settled refusal of the read (never a wait)
      const reason = String(settled.reason || '')
      return { refused: { guard: settled.code || 'script:runtime',
        message: /^This indicator/.test(reason) ? reason : `This indicator reads \`${id}\`: ${reason}` } }
    }
    const c = cols.v
    if (rows.length || !c) return { pending: true }
    if (c.length !== bars.length) return { refused: { guard: 'script:runtime', message: `the data read ${id} could not be computed on this chart` } }
    out[dataFieldKey(id, field)] = Array.from(c, (v) => (Number.isFinite(v) ? v : null))
    if (daily && id === EVERY_REPORT_READ) out[REPORTS_KEY] = reportSessions(ctx)
  }
  return { columns: out, missing, unserved }
}

/**
 * ⭐⭐ (2026-12-29) THE SAVED INDICATORS A SCRIPT USES, AS COLUMNS (`compute.uses`, `bar.use(name)`): each pinned copy is
 * an ordinary formula document (`jsLane/scriptUses.js::definitionOfUse`) computed by the formula lane on these bars, as a
 * data read is. `{columns: {'use:<alias>': (number|null)[]}}`, `{pending: true}` or `{refused: {guard, message}}`.
 * ⛔ NEVER A COLUMN OF BLANKS IN PLACE OF ONE: a copy the formula lane refuses refuses the RUN, naming the indicator.
 */
function usesColumns(def, bars, ctx, computeFor) {
  const uses = scriptUsesOf(def)
  if (!uses.length) return { columns: {} }
  const out = {}
  for (const use of uses) {
    const who = nameOfUse(use)
    // ⭐⭐ (2026-12-29) a saved PROGRAM's copy is its own run on these bars (the script lane, through the same door), at
    // the settings it was saved with. It keeps the chart pane it is computed for: its place in the worker's queue is
    // this chart's (`windowColumns`, `slot`), so two charts drawing one program never take each other's turn.
    const program = isProgramCopy(use)
    const key = columnOfUse(use)
    let cols
    try {
      cols = computeFor(definitionOfUse(def, use), bars, settingsOfUse(use),
        program ? { ...(ctx || {}) } : { ...(ctx || {}), hostPane: undefined }) || {}
    } catch (e) {
      // a copy the formula lane will not run at all (a function this table no longer holds): its own refusal, by name
      return { refused: { guard: (e && (e.guard || e.code)) || 'script:runtime',
        message: `This indicator uses ${who}: ${String((e && e.message) || e).slice(0, 300)}` } }
    }
    const report = otherSymbolReport(cols)
    const rows = report && Array.isArray(report.refused) ? report.refused : []
    const settled = rows.find((r) => !otherSymbolPending(r))
    const err = columnErrors(cols)[key]
    if (err) return { refused: { guard: err.guard || 'script:runtime', message: `This indicator uses ${who}: ${err.message || 'it could not be computed on this chart'}` } }
    if (settled !== undefined) return { refused: { guard: settled.code || 'script:runtime', message: `This indicator uses ${who}: ${String(settled.reason || 'it could not be computed on this chart')}` } }
    const c = cols[key]
    // (a program's copy still running hands nothing, or its last picture marked stale: neither is this run's number)
    if (rows.length || !c || isHostLanePending(cols)) return { pending: true }
    if (c.length !== bars.length) return { refused: { guard: 'script:runtime', message: `This indicator uses ${who}, which could not be computed on this chart` } }
    out[keyOfUse(use.alias)] = Array.from(c, (v) => (Number.isFinite(v) ? v : null))
  }
  return { columns: out }
}

let _frameSerial = 1
const _frameSerials = new WeakMap()
const DAY_FIELD = Object.freeze({ open: 'o', high: 'h', low: 'l', close: 'c', volume: 'v' })

/** One number per daily frame handed (its bars array and whether its newest day is final): a frame that lands or moves
 *  is a new run key. */
function frameSerial(frame) {
  const bars = frame && frame.bars
  if (!bars || typeof bars !== 'object') return '0'
  let s = _frameSerials.get(bars)
  if (!s) { s = _frameSerial++; _frameSerials.set(bars, s) }
  // (2026-12-22) and the other symbols' daily bars in it: QQQ's landing after the chart's own, or its forming day moving, kept
  // the picture of the run that had none of them (blank until the chart's own daily bars next changed)
  const others = Object.entries(frame.symbols || {}).map(([sym, rows]) => {
    const last = rows && rows.length ? rows[rows.length - 1] : null
    return `,${sym}:${rows ? rows.length : 0}:${last ? `${last.t}/${last.c}/${last.h}/${last.l}/${last.v}` : ''}`
  }).join('')
  return `${s}${frame.newestFinal ? 'f' : '?'}${others}`
}

/**
 * ⭐⭐ (2026-11-30, gap #1) The other symbols and higher timeframes a script declared, as the run is handed them:
 * `{sig: ''}` (it declares none), `{refused: {guard, message}}`, `{pending: true}` (a symbol's bars are not in hand
 * yet), or `{sig, supply: {symbols, timeframes, read}}` where `read(key)` computes ONE read through the formula lane.
 */
export function readSupply(def, bars, ctx, computeFor, inputs = null) {
  if (!scriptHasReads(def)) return { sig: '', missing: [] }
  const whole = scriptReadRefusal(def)
  if (whole) return { refused: whole }
  const { symbols, timeframes } = scriptReadsOf(def)
  const secondary = ctx && ctx.secondary
  const missing = []
  if (symbols.length) {
    const decision = resolveFormulaSymbols(def, { secondary, framed: !!(ctx && ctx.framed) })
    // (only the declared symbols: a declared DATA read is decided as its own formula, `dataColumns`)
    decision.refused = decision.refused.filter((r) => symbols.includes(String(r.ticker || '').trim().toUpperCase()))
    // ⭐⭐ (2026-12-13) a symbol whose bars are settled as absent is read as blanks and named, never the whole run's stop
    for (const r of decision.refused) {
      if (!otherSymbolPending(r) && hasNoData(r.ticker, r.code, ctx)) missing.push(String(r.ticker).trim().toUpperCase())
    }
    decision.refused = decision.refused.filter((r) => !missing.includes(String(r.ticker || '').trim().toUpperCase()))
    const settled = decision.refused.find((r) => !otherSymbolPending(r))
    if (settled) {
      const reason = String(settled.reason || '')
      return { refused: { guard: settled.code,
        message: /^This indicator/.test(reason) ? reason : `This indicator reads \`${settled.ticker}\`: ${reason}` } }
    }
    if (decision.refused.length) return { pending: true }
  }
  // ⭐⭐ (2026-12-01) `bar.tf('D')` on a chart below a day is the formula lane's daily read: computed on the symbol's DAILY
  // bars the binder hands beside the chart's (`ctx.dailyFrame`, `dailyReadSupply.js`, which reads a script's declared
  // reads as its trees) and placed as the LAST FINISHED day. A host that hands none refuses the run by name, never runs it
  // on a column of blanks. (On a chart of a day or longer the formula lane refuses the read itself, by its own name.)
  const daily = timeframes.includes(SCRIPT_DAILY_READ) && isBelowADay(ctx && ctx.tf)
  if (daily && !(ctx && ctx.dailyFrame)) {
    return { refused: { guard: DAILY_READ_NO_DAILY_BARS, message: "This indicator reads the timeframe 'D' (the last "
      + "finished day on each bar of a chart below a day), and this view holds no daily bars beside the chart's, so it is "
      + 'not computed' } }
  }
  const ib = ctx && Array.isArray(ctx.intrabarDays) ? ctx.intrabarDays : null
  const inner = scriptMinuteSupply(def, ctx && ctx.lowerTf, ctx && ctx.tf, inputs)   // (2026-12-31) the minutes inside each bar
  const sig = `${otherSymbolsSignature(def, secondary, ctx && ctx.tf)}|tf:${(ctx && ctx.tf) || ''}|ext:${ctx && ctx.extended === true ? 1 : 0}`
    + (ib ? `|ib:${ib.length}:${ib.length ? ib[ib.length - 1].t : ''}:${ib.length ? ib[ib.length - 1].c : ''}` : '')
    + Object.entries((ctx && ctx.intrabarSymbols) || {}).map(([s, r]) => `|ib:${s}:${r.length}:${r.length ? `${r[r.length - 1].t}:${r[r.length - 1].c}` : ''}`).join('')
    + (daily || (ctx && ctx.dailyFrame && isBelowADay(ctx.tf) && timeframes.some((t) => t === 'W' || t === 'M'))
      ? `|day:${frameSerial(ctx.dailyFrame)}` : '')
    + (inner ? `|min:${inner.sig || ''}` : '')
  // ⭐ (2026-12-13) THE CHART'S OWN DAILY READ k DAYS BACK, AS ONE PLACEMENT: the formula lane's `tf(field[k], 'D')` is the
  // field of daily bar j - k placed where daily bar j is (`interpret.js`, `supply.place`), so the daily bars' own index is
  // placed ONCE a run and every k of every field is read off it (a 14-day ATR reads 42 values: one placement, not 42
  // computes). Held equal to the formula lane bar for bar by jsLaneTfBack.test.js.
  // ⭐⭐ (2026-12-20) the daily frame is used by a weekly or monthly read below a day too (`weeksOnDays`), whenever handed
  const frame = daily ? ctx.dailyFrame
    : (ctx && ctx.dailyFrame && isBelowADay(ctx.tf) && timeframes.some((t) => t === 'W' || t === 'M') ? ctx.dailyFrame : null)
  let dayIndex = null
  const dailyBack = (field, back) => {
    const rows = frame.bars
    if (!dayIndex) dayIndex = frame.place(Float64Array.from(rows, (_, j) => j), bars, String(ctx.tf))
    const f = DAY_FIELD[field]
    return Array.from(dayIndex, (j) => {
      const row = Number.isInteger(j) && j - back >= 0 ? rows[j - back] : null
      return row && Number.isFinite(row[f]) ? row[f] : null
    })
  }
  // ⭐⭐ (2026-12-20) A WEEKLY OR MONTHLY READ BELOW A DAY IS COMPUTED ON THE DAILY BARS, as Deepvue and TradingView read
  // real weekly bars: weeks resampled from the chart's own 5 minute bars closed on the last 5 minute bar (not the official
  // close; the post-market's with extended hours on) and began where the chart's history did. On a daily chart each day
  // shows the last COMPLETED week (`interpret.js`), so placing that column on the day each chart bar is inside is the
  // same last completed week, never the forming one. Held equal by jsLaneWeeksOnDays.test.js and its server twin.
  const weeksOnDays = (tf, field, back, rows = frame.bars) => {
    const cols = computeFor(readDefinition(def, '', tf, field, back, false), rows, {},
      { ...(ctx || {}), tf: 'D', hostPane: undefined, dailyFrame: undefined, intrabarDays: undefined }) || {}
    const err = columnErrors(cols).v
    if (err) return { guard: err.guard || 'script:runtime', message: err.message || `the read ${tf} could not be computed` }
    const c = cols.v
    if (!c || c.length !== frame.bars.length) return null
    const placed = frame.place(Float64Array.from(c, (v) => (Number.isFinite(v) ? v : NaN)), bars, String(ctx.tf), { inside: true })
    return placed && placed.length === bars.length ? { v: Array.from(placed, (v) => (Number.isFinite(v) ? v : null)) } : null
  }
  // ⭐⭐⭐ (2026-12-21, MEASURED on Deepvue's real chart: community 284 on AMD daily read the week holding the bar) A DEEPVUE
  // WEEKLY OR MONTHLY READ OF THE CHART'S SYMBOL IS THE PERIOD THE BAR IS INSIDE, on a daily chart and below a day: the
  // daily bars (the chart's own on a daily chart, else the daily frame) grouped into weeks or months as the engine buckets
  // them (`tfBucket`), the read computed on those periods (a past one complete, the forming one so far), each day given its
  // own period's value, and each chart bar below a day the day it is inside. Server twin: script_server_lane.periods_inside.
  const periodsInside = (tf, field, rows, placeOn) => {
    if (!rows || !rows.length) return null
    const periods = [], periodOf = new Array(rows.length)
    let last = null
    rows.forEach((row, j) => {
      // (2026-12-21) a row whose day cannot be read (a time in milliseconds, none at all) is in no period: it has no value,
      // as on the server (`periods_on_rows`). ⚰️ `tfBucket(null)` threw, and the whole read with it.
      const iso = row && isoDay(row.t)
      if (!iso) { periodOf[j] = -1; return }
      const k = tfBucket(iso, tf)
      if (!last || last.k !== k) { last = { k, t: row.t, o: row.o, h: row.h, l: row.l, c: row.c, v: 0 }; periods.push(last) }
      if (Number.isFinite(row.h)) last.h = Number.isFinite(last.h) ? Math.max(last.h, row.h) : row.h
      if (Number.isFinite(row.l)) last.l = Number.isFinite(last.l) ? Math.min(last.l, row.l) : row.l
      if (Number.isFinite(row.c)) last.c = row.c
      if (Number.isFinite(row.v)) last.v += row.v
      periodOf[j] = periods.length - 1
    })
    const pbars = periods.map(({ t, o, h, l, c, v }) => ({ t, o, h, l, c, v }))
    const cols = computeFor(readDefinition(def, '', '', field, 0, false), pbars, {},
      { ...(ctx || {}), tf, hostPane: undefined, dailyFrame: undefined, intrabarDays: undefined }) || {}
    const err = columnErrors(cols).v
    if (err) return { guard: err.guard || 'script:runtime', message: err.message || `the read ${tf} could not be computed` }
    const c = cols.v
    if (!c || c.length !== pbars.length) return null
    const perDay = Float64Array.from(rows, (_, j) => (periodOf[j] >= 0 && Number.isFinite(c[periodOf[j]]) ? c[periodOf[j]] : NaN))
    const placed = placeOn ? placeOn(perDay) : perDay
    return placed && placed.length === bars.length ? { v: Array.from(placed, (v) => (Number.isFinite(v) ? v : null)) } : null
  }
  // ⭐⭐ (2026-12-22, dev ask multi_timeframe-D004) THE START OF THE WEEK OR MONTH A CLOSE IS OF (`bar.tf('W', 'time', k)`):
  // the close's own read, on the same rows with each row's prices replaced by the start of its period (Monday, or the 1st),
  // so it is placed, moved back and blanked exactly as the close is. Server twin: script_server_lane.period_starts.
  const periodStarts = (tf, back) => {
    const dated = (rows) => rows.map((row) => { const at = periodStartMs(row && isoDay(row.t), tf); return { ...row, o: at, h: at, l: at, c: at } })
    if (frame && typeof frame.place === 'function') return weeksOnDays(tf, 'close', back, dated(frame.bars))
    if (isBelowADay(ctx && ctx.tf)) return { v: new Array(bars.length).fill(null) }      // no days held: no date, never a guess
    const days = onWeeks && tf === 'M' ? monthsOnDays('', 'close', back, dated) : null
    if (days) return days
    const own = ownTimeframeRead(tf, ctx && ctx.tf)
    const cols = computeFor(readDefinition(def, '', own ? '' : tf, 'close', back, false), dated(bars), {}, { ...(ctx || {}), hostPane: undefined }) || {}
    const err = columnErrors(cols).v
    if (err) return { guard: err.guard || 'script:runtime', message: err.message || `the start of the period ${tf} could not be computed` }
    return cols.v && cols.v.length === bars.length ? { v: Array.from(cols.v, (v) => (Number.isFinite(v) ? v : null)) } : null
  }
  // ⭐⭐⭐ (2026-12-22, found with set x X051) A MONTHLY READ ON A WEEKLY CHART IS THE CALENDAR MONTH, as TradingView's is: computed
  // on the symbol's DAILY bars exactly as on a daily chart, and each week shows what its last day shows there. ⚰️ It grouped
  // the chart's own weeks, so a month ran from Friday to Friday. Where a symbol's days are not held at all, the weeks are
  // grouped as before for EVERY bar of that read and the indicator says so; weeks older than the held days are left blank
  // and that is said: one read never mixes the two. Server twin: script_server_lane.months_on_weeks.
  const notes = []
  const note = (code, reason) => { if (!notes.some((n) => n.code === code && n.reason === reason)) notes.push({ code, reason }) }
  const onWeeks = String(ctx && ctx.tf).toUpperCase() === 'W'
  // ⭐ Each field is computed ONCE a run: a day shows its month's one value, and k months back is what the k-th month before
  // shows (the read-ahead asks about thirty of them, each over the whole daily history when computed one by one)
  const daysOf = new Map()
  const monthsShown = new Map()
  const monthsOnDays = (sym, field, back, dated) => {
    const rows = sym ? ((ctx && ctx.intrabarSymbols) || {})[sym] : ib
    const who = sym || (ctx && ctx.sym) || 'this symbol'
    if (!rows || !rows.length) { note(MONTHS_FROM_WEEKS, monthsFromWeeksSentence(who)); return null }
    if (!daysOf.has(sym)) {
      const last = new Map(), monthOf = [], ends = []        // a week's last day; each day's month, counted; each month's last day
      let seen = null
      rows.forEach((row, j) => {
        const iso = row && isoDay(row.t)
        if (iso) {
          last.set(PERIOD_KEY.W(iso), j)
          if (PERIOD_KEY.M(iso) !== seen) { seen = PERIOD_KEY.M(iso); ends.push(j) }
          ends[ends.length - 1] = j
        }
        monthOf.push(ends.length - 1)
      })
      daysOf.set(sym, { monthOf, ends, at: bars.map((b) => { const iso = b && isoDay(b.t); return iso && last.has(PERIOD_KEY.W(iso)) ? last.get(PERIOD_KEY.W(iso)) : -1 }) })
    }
    const { at, monthOf, ends } = daysOf.get(sym)
    if (at.length && at[0] < 0 && at.some((j) => j >= 0)) note(MONTHS_FROM_DAY, monthsFromDaySentence(who, isoDay(rows[0].t)))
    const key = `${sym}|${field}|${dated ? 1 : 0}`
    const shift = (v) => ({ v: at.map((j) => (j >= 0 && monthOf[j] >= back && Number.isFinite(v[monthOf[j] - back]) ? v[monthOf[j] - back] : null)) })
    if (monthsShown.has(key)) return shift(monthsShown.get(key))
    const cols = computeFor(readDefinition(def, '', 'M', field, 0, false), dated ? dated(rows) : rows, {}, { ...(ctx || {}), tf: 'D',
      hostPane: undefined, dailyFrame: undefined, intrabarDays: undefined, intrabarSymbols: undefined, historyFromListing: undefined, listingStart: undefined }) || {}
    const err = columnErrors(cols).v
    if (err) return { guard: err.guard || 'script:runtime', message: err.message || 'the read M could not be computed' }
    const c = cols.v
    if (!c || c.length !== rows.length) return { guard: 'script:runtime', message: 'the read M could not be computed on this chart' }
    monthsShown.set(key, ends.map((j) => c[j]))
    return shift(monthsShown.get(key))
  }
  // (2027-01-02, 200 weeks of highs and lows on 9,000 days: 400 runs of the formula engine, 3 s) A PERIOD k BACK IS FOUND, NOT
  // COMPUTED AGAIN: the same read over each bar's own number says which period a bar has, in order, so the values the read
  // at 0 gives are the whole list and every k is a step along it. Null hands the read to the engine, as before.
  const shifted = new Map()
  const plainColumn = (tf, field, rows, tag) => {
    const d = readDefinition(tag ? { ...def, id: `${def && def.id}${tag}` } : def, '', tf, field, 0, false)
    const cols = computeFor(tag ? { ...d, compute: { ...d.compute, fn: `${d.compute.fn}${tag}` } } : d, rows, {}, { ...(ctx || {}), hostPane: undefined }) || {}
    return !columnErrors(cols).v && cols.v && cols.v.length === bars.length ? cols.v : null
  }
  const periodsBack = (tf, field, back) => {
    if (!shifted.has(tf)) {
      const nos = plainColumn(tf, 'high', bars.map((b, i) => ({ ...b, o: i + 1, h: i + 1, l: i + 1, c: i + 1, v: 1 })), '~periods')
      const at = [], first = []
      let sure = !!nos
      for (let i = 0; sure && i < nos.length; i++) {
        if (!Number.isFinite(nos[i])) { if (first.length) sure = false; at.push(-1); continue }
        if (!first.length || nos[i] !== nos[first[first.length - 1]]) { if (first.length && nos[i] < nos[i - 1]) sure = false; first.push(i) }
        at.push(first.length - 1)
      }
      shifted.set(tf, sure ? { at, first, values: new Map() } : null)
    }
    const p = shifted.get(tf)
    if (!p) return null
    if (!p.values.has(field)) { const c = plainColumn(tf, field, bars, ''); p.values.set(field, c && p.first.map((i) => c[i])) }
    const values = p.values.get(field)
    return values && p.at.map((j) => (j >= back && Number.isFinite(values[j - back]) ? values[j - back] : null))
  }
  const read = (key) => {
    // (2026-12-13) `<sym>|<tf>|<field>|<k>`: k closed periods back, the formula lane's `tf(field[k], code)`
    const k = parseReadKey(key)
    if (!k) return { guard: 'script:runtime', message: `the read ${key} is not a read` }
    if (k.intrabars && k.tf !== 'D') {
      const held = ctx && ctx.lowerTf && typeof ctx.lowerTf.get === 'function' ? ctx.lowerTf.get(lowerTfSourceOf(k.tf)) : null
      const v = minuteIntrabarColumn(bars, held && held.bars, ctx && ctx.tf, k.tf, k.field, k.extended === true)
      if (!v) return { guard: SCRIPT_INTRABARS_CHART, message: `bar.intrabars('${k.tf}') reads the ${k.tf}-minute bars inside each bar, and this chart's bars are shorter than that: open it on a longer timeframe` }
      const said = held && minutesHeldNote(bars, v, k.tf, (ctx && ctx.sym) || 'this symbol')
      if (said) note(said.code, said.reason)
      return { v }
    }
    if (k.intrabars) {
      const v = intrabarColumn(bars, ctx && ctx.intrabarDays, ctx && ctx.tf, k.field)
      return v ? { v } : { guard: SCRIPT_INTRABARS_CHART, message: INTRABARS_CHART_SENTENCE }
    }
    const { sym, tf, field, back, inside } = k
    if (k.start) return periodStarts(tf, back) || { guard: 'script:runtime', message: `the read ${key} could not be computed on this chart` }
    if (missing.includes(sym)) return { v: k.raw && field !== 'index' ? [] : new Array(bars.length).fill(null) }
    if (k.raw) {
      // ⭐⭐ (2026-12-20, SEC-06) the daily bars' own arrays, and the day each chart bar is inside (`READ_RAW`)
      if (!frame || typeof frame.place !== 'function') {
        return { guard: DAILY_READ_NO_DAILY_BARS, message: "This indicator walks the daily bars (the timeframe 'D') on a "
          + 'chart below a day, and this view holds no daily bars beside the chart\'s, so it is not computed' }
      }
      // (2026-12-22) another symbol's are ITS daily rows, by their own index: the day each chart bar is inside is the chart
      // symbol's (one placement, as the scalar read's), and that day's row of the other symbol, none where it has none
      const rows = sym ? ((frame.symbols && frame.symbols[sym]) || []) : frame.bars
      if (field === 'index') {
        const rowOn = sym ? new Map(rows.map((row, j) => [isoDay(row && row.t), j])) : null
        const at = (row, j) => (!rowOn ? j : rowOn.has(isoDay(row && row.t)) ? rowOn.get(isoDay(row.t)) : NaN)
        const placed = frame.place(Float64Array.from(frame.bars, at), bars, String(ctx.tf), { inside: true })
        return { v: Array.from(placed, (j) => (Number.isInteger(j) && j >= 0 ? j : -1)) }
      }
      return { v: rows.map((row) => {
        const x = field === 'time' ? barTimeMs(row.t) : row[DAY_FIELD[field]]
        return Number.isFinite(x) ? x : null
      }) }
    }
    if (frame && !sym && tf === SCRIPT_DAILY_READ && back > 0 && DAY_FIELD[field] && typeof frame.place === 'function') {
      const v = dailyBack(field, back)
      if (v.length === bars.length) return { v }
    }
    if (!sym && (tf === 'W' || tf === 'M') && inside) {
      let w = null
      if (isBelowADay(ctx && ctx.tf)) {
        if (!frame || typeof frame.place !== 'function') {
          return { guard: DAILY_READ_NO_DAILY_BARS, message: `This indicator reads the ${tf === 'W' ? 'week' : 'month'} each bar is `
            + 'in, built from the daily bars, and this view holds no daily bars beside the chart\'s, so it is not computed' }
        }
        w = periodsInside(tf, field, frame.bars, (perDay) => frame.place(perDay, bars, String(ctx.tf), { inside: true }))
      } else if (String(ctx && ctx.tf).toUpperCase() === SCRIPT_DAILY_READ) {
        w = periodsInside(tf, field, bars, null)                  // a daily chart: its own bars are the days
      }
      if (w) return w
      if (isBelowADay(ctx && ctx.tf) || String(ctx && ctx.tf).toUpperCase() === SCRIPT_DAILY_READ) {
        return { guard: 'script:runtime', message: `the read ${key} could not be computed on this chart` }
      }
    }
    if (frame && !sym && (tf === 'W' || tf === 'M') && !inside && typeof frame.place === 'function') {
      const w = weeksOnDays(tf, field, back)
      if (w) return w
    }
    // ⭐⭐ (2026-12-19, the owner's ATR% cloud: "daily SMA and ATR on every timeframe") A READ AT THE CHART'S OWN TIMEFRAME
    // IS THE CHART'S OWN BARS, as Pine's request.security at the chart's timeframe is (and Deepvue's `resolve` of '1D' on a
    // daily chart): `bar.tfTa('D', 'atr', 14)` on a daily chart is that chart's 14-day ATR, never a refusal. One program
    // then reads daily values on every chart, its own timeframe included (`ownTimeframeRead`).
    if (onWeeks && tf === 'M' && !inside) {
      const w = monthsOnDays(sym, field, back, null)
      if (w) return w
    }
    const own = ownTimeframeRead(tf, ctx && ctx.tf)
    if (back > 0 && tf && !sym && !own && !inside && SHIFTED_FIELDS.includes(field)) {
      const v = periodsBack(tf, field, back)
      if (v) return { v }
    }
    const cols = computeFor(readDefinition(def, sym, own ? '' : tf, field, back, !own && inside === true), bars, {}, { ...(ctx || {}), hostPane: undefined }) || {}
    const err = columnErrors(cols).v
    if (err) return { guard: err.guard || 'script:runtime', message: err.message || `the read ${key} could not be computed` }
    const c = cols.v
    if (!c || c.length !== bars.length) return { guard: 'script:runtime', message: `the read ${key} could not be computed on this chart` }
    return { v: Array.from(c, (v) => (Number.isFinite(v) ? v : null)) }
  }
  return { sig: `${sig}${missing.length ? `|none:${missing.join(',')}` : ''}`, supply: { symbols, timeframes, read }, missing, notes }
}

const SHIFTED_FIELDS = Object.freeze(['open', 'high', 'low', 'close', 'volume'])

/** ⭐⭐ (2026-12-19) Is a declared timeframe read the chart's own timeframe (`'D'` on a daily chart, `'W'` on a weekly)?
 *  Such a read is computed on the chart's own bars. The server's twin is `script_server_lane.own_timeframe_read`. */
export function ownTimeframeRead(code, chartTf) {
  if (!code || chartTf === undefined || chartTf === null || chartTf === '') return false
  return String(code).trim().toUpperCase() === String(chartTf).trim().toUpperCase()
}

// ⭐⭐ (2026-12-12) THE LAST PICTURE STAYS WHILE A NEW RUN COMPUTES, as the formula lane's does (`hostLaneAsync.js`): the same
// pane (document, settings, symbol, timeframe), its columns put on the new bars by their time, its drawings left as drawn
// (`binder.js`, the held instances). A symbol or timeframe switch is another pane: never another symbol's values.
const PICTURES_MAX = 32
const pictures = new Map()
const paneOf = (def, inputs, ctx) => JSON.stringify([ctx && ctx.hostPane, def.id, hashText(def.compute.source), inputs || {}, ctx && ctx.sym, ctx && ctx.tf])
function rememberPicture(pane, bars, columns) {
  pictures.delete(pane)
  pictures.set(pane, { bars, columns })
  if (pictures.size > PICTURES_MAX) pictures.delete(pictures.keys().next().value)
}
function pendingPicture(pane, bars) {
  const p = pictures.get(pane)
  if (!p) return {}
  if (p.heldFor !== bars) {
    p.held = Object.defineProperty(realignOnTime(p.columns, p.bars, bars), HOST_PENDING_KEY, { value: { stale: true }, enumerable: false })
    p.heldFor = bars
  }
  return p.held
}

/** `bar.intrabars` on a chart below a day */
export const SCRIPT_INTRABARS_CHART = 'script:intrabars-chart'
const INTRABARS_CHART_SENTENCE = "bar.intrabars('D') reads the days inside a weekly or monthly bar (on a daily chart, the day "
  + "itself); this chart's bars are shorter than a day, so it reads none: a daily value there is bar.tf('D')"
const INTRABAR_PICK = { open: 'o', high: 'h', low: 'l', close: 'c', volume: 'v' }
/** The calendar start of the week (Monday) or month (the 1st) a day is in, in ms, or NaN for no day. */
export function periodStartMs(iso, code) {
  if (!iso) return NaN
  const at = Date.parse(`${code === 'M' ? `${iso.slice(0, 7)}-01` : iso.slice(0, 10)}T00:00:00Z`)
  return code === 'M' ? at : at - ((new Date(at).getUTCDay() + 6) % 7) * 86400000
}
const PERIOD_KEY = { W: (iso) => tfBucket(iso, 'W'), M: (iso) => iso.slice(0, 7) }

/** ⭐⭐ (2026-12-13) THE DAYS INSIDE EACH CHART BAR (`bar.intrabars('D', field)`): per chart bar, `field` of every daily bar
 *  in its week (a weekly chart) or month (a monthly chart), oldest first, `time` in ms; on a daily chart the bar itself.
 *  A bar whose days are not held reads []. null on a chart below a day. The server's twin is
 *  `script_server_lane.intrabar_column`. */
export function intrabarColumn(chartBars, days, chartTf, field) {
  const list = Array.isArray(chartBars) ? chartBars : []
  const val = (b) => {
    if (field === 'time') return barTimeMs(b.t)
    const x = b[INTRABAR_PICK[field]]
    return typeof x === 'number' && Number.isFinite(x) ? x : null
  }
  if (chartTf === 'D') return list.map((b) => [val(b)])
  const keyOf = PERIOD_KEY[chartTf]
  if (!keyOf) return null
  const groups = new Map()
  for (const b of Array.isArray(days) ? days : []) {
    const iso = b && isoDay(b.t)
    if (!iso) continue
    const key = keyOf(iso)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(val(b))
  }
  return list.map((b) => {
    const iso = b && isoDay(b.t)
    return iso && groups.has(keyOf(iso)) ? groups.get(keyOf(iso)).slice() : []
  })
}

function errorColumns(def, code, message) {
  const errs = {}
  const keys = scriptColumnKeysOf(def)
  // (2026-12-31) a program of levels and drawings holds no column to say its stop on: its levels carry it
  for (const k of keys.length ? keys : ((def && def.plots) || []).filter((p) => p && p.key).map((p) => p.key)) errs[k] = { guard: code, message }
  return withColumnErrors({}, errs)
}

/**
 * The columns of a script document on these bars: the memoised run, `{}` while it computes, or every output refused
 * by name. `computeFor` is the registry's (passed in: this module must not import the registry it serves).
 */
export function scriptColumnsFor(def, bars, inputs, ctx, computeFor) {
  const all = Array.isArray(bars) ? bars : []
  const most = workerClient() ? SCRIPT_MAX_BARS : pageBars()
  // (a page run is synchronous: a stop that fits a shorter history is run again at once, at most FIT_TRIES times)
  for (let pass = 0; ; pass += 1) {
    const fit = fitOf(fitKeyOf(def, inputs, ctx))
    const cap = fit ? Math.min(most, fit.bars) : most
    const win = scriptWindowOf(all, cap)
    const cols = win === all ? windowColumns(def, all, inputs, ctx, computeFor)
      // ⭐⭐ (2026-12-12) a chart longer than one run reads: the newest bars, put back on their candles, and said so. Its reads
      // are computed on those bars too, which no longer start at the symbol's first bar.
      : onChartBars(windowColumns(def, win, inputs, { ...(ctx || {}), historyFromListing: false }, computeFor), win, all, !!fit && cap < most)
    const again = fitOf(fitKeyOf(def, inputs, ctx))
    if (pass >= FIT_TRIES || !again || again === fit) return cols
  }
}

// ⭐⭐ (2026-12-21) A PROGRAM WHOSE WORK GROWS WITH THE SQUARE OF THE HISTORY FITS A SHORTER ONE, never refused outright.
// Deepvue's own scripts loop over every earlier bar on every bar ("highest volume since IPO": P2P Volume, Volume Pro): at
// 4,000 five-minute bars they draw, and at the 12,000 to 30,000 a backfilled intraday chart holds the work limit
// (linear in the bars: `scriptLimits.js`) stopped them, "not drawn". Deepvue loads less intraday history, and the scripts
// say they compare against the bars loaded. A stopped run names the bar it had reached; its work being c*i a bar, the
// history that fits is reached^2 / bars (a share under it), and the run is asked again on that many newest bars. Stopped by
// the clock instead (a page run's 4 s), the bars it reached are the bars that fit in that time. A loop that never ends
// reaches about as far on any history, so its refit is smaller each time and ends under FIT_MIN: refused, as before.
const FIT_SHARE = 0.85
// ⭐ (2026-12-21) 400: Deepvue draws these programs on its ~420 bars of 5 minute history; a fit it would draw is never refused
const FIT_MIN = 400
const FIT_TRIES = 2
const fitted = new Map()             // fitKeyOf -> { bars, tries }
// ⭐ (2026-12-21) A FIT OUTLIVES A RELOAD OF THE TAB (sessionStorage, keyed by fitKeyOf, which holds the source's hash): a
// reload no longer pays the stopped run on the whole history (~5 s) before the fitted one. A store that cannot be read or
// written is no store (the fit is then this page's only, as before).
const FIT_STORE = 'uct.jsLane.fit|'
function fitStore() { try { return globalThis.sessionStorage || null } catch { return null } }
function fitOf(k) {
  const held = fitted.get(k)
  if (held) return held
  try {
    const raw = fitStore() && fitStore().getItem(FIT_STORE + k)
    const v = raw ? JSON.parse(raw) : null
    if (v && Number.isInteger(v.bars) && v.bars >= FIT_MIN && Number.isInteger(v.tries)) { fitted.set(k, v); return v }
  } catch { /* no store */ }
  return undefined
}
function keepFit(k, v) {
  fitted.set(k, v)
  try { if (fitStore()) fitStore().setItem(FIT_STORE + k, JSON.stringify(v)) } catch { /* no store */ }
}
/** ⭐⭐ (2026-12-21) The most bars a program whose work is c*i on bar i fits, stopped by its work at bar `reached` of `n`.
 *  Its work through bar W is c*W^2/2, the budget of a run on W bars `limitsFor(W).ticks * TICK_STEPS`: so c is
 *  2*budget(n)/reached^2, and W the most bars whose work is within their own budget. ⚰️ reached^2/n took the budget as
 *  linear in the bars, and below 5,000 bars it is not (a 25,000-tick floor): a 1,200-bar chart stopped at bar 531 fitted
 *  199 bars (refused), where 531 fit. */
function fitForWork(n, reached) {
  const budget = (w) => limitsFor(w).ticks * TICK_STEPS
  const c = 2 * budget(n) / (reached * reached)
  let lo = 0, hi = n
  while (lo < hi) {                     // the work less the budget only grows past where it first exceeds it
    const mid = Math.ceil((lo + hi) / 2)
    if (c * mid * mid / 2 <= budget(mid)) lo = mid
    else hi = mid - 1
  }
  return lo
}
function fitKeyOf(def, inputs, ctx) {
  const source = def && def.compute && typeof def.compute.source === 'string' ? def.compute.source : ''
  return `${def && def.id}|${hashText(source)}|${ctx && ctx.tf}|${JSON.stringify(inputs || {})}`
}
/** A run stopped on its work: the shorter history it fits, remembered for this script on this timeframe. True when one was. */
function fitAfterStop(def, inputs, ctx, n, error) {
  const work = error && error.code === 'script:work-limit'
  if (!error || (!work && error.code !== 'script:deadline') || !Number.isInteger(error.reached) || error.reached <= 0) return false
  const k = fitKeyOf(def, inputs, ctx)
  const prev = fitOf(k)
  const tries = (prev ? prev.tries : 0) + 1
  const bars = Math.floor(FIT_SHARE * (work ? fitForWork(n, error.reached) : error.reached))
  if (tries > FIT_TRIES || bars < FIT_MIN || bars >= n) return false
  keepFit(k, { bars, tries })
  return true
}

/**
 * ⭐⭐ (2026-12-27) EVERYTHING A RUN OF THIS SCRIPT IS HANDED BESIDE ITS BARS, decided before any run: its UCT data reads
 * (`dataColumns`), then the other symbols and higher timeframes it declares (`readSupply`). `{refused: {guard, message}}`,
 * `{pending: true}` (a read's bars or document are not in hand yet), or `{data, reads, noData, unserved}` where `reads` is
 * `readSupply`'s own answer (`sig`, `supply`). ONE order for the chart's run (`windowColumns`) and for a run beside the
 * chart (the Code tab's look inside a bar, `builder/inspect/jsInspection.js`), so that look reads what the chart reads.
 */
export function scriptSupplyFor(def, bars, inputs, ctx, computeFor) {
  const list = Array.isArray(bars) ? bars : []
  // ⭐⭐ (2026-12-16) A DECLARATION THAT CANNOT BE SUPPLIED AT ALL IS SAID BEFORE ANYTHING IS WAITED FOR (see `windowColumns`)
  const at = scriptDocumentAt(def, inputs)
  const whole = scriptHasReads(at) ? scriptReadRefusal(at) : null
  if (whole) return { refused: whole }
  const dataSupply = dataColumns(at, list, ctx, computeFor)   // (2026-12-22) a port's setting may name a data read
  if (dataSupply.refused) return { refused: dataSupply.refused }
  if (dataSupply.pending) return { pending: true }
  const usesSupply = usesColumns(at, list, ctx, computeFor)   // (2026-12-29) the saved indicators it uses, beside its data
  if (usesSupply.refused) return { refused: usesSupply.refused }
  if (usesSupply.pending) return { pending: true }
  // ⭐⭐ (2026-11-30, gap #1) its declared reads: refused or still loading decide the answer before any run
  // (2026-12-13, rank 4) the member's symbol settings are reads too
  const reads = readSupply(at, list, ctx, computeFor, inputs)
  if (reads.refused) return { refused: reads.refused }
  if (reads.pending) return { pending: true }
  return { data: { ...dataSupply.columns, ...usesSupply.columns }, reads, noData: [...(dataSupply.missing || []), ...(reads.missing || [])],
    unserved: dataSupply.unserved || {} }
}

function windowColumns(def, bars, inputs, ctx, computeFor) {
  const source = def && def.compute && typeof def.compute.source === 'string' ? def.compute.source : ''
  const list = Array.isArray(bars) ? bars : []
  // ⭐⭐ (2026-12-16) A DECLARATION THAT CANNOT BE SUPPLIED AT ALL IS SAID BEFORE ANYTHING IS WAITED FOR. Nothing is fetched
  // for it (`scriptFetchSymbols`), so a data read beside it never arrives: ⚰️ asked first, that read was "still loading"
  // for good and the pane said "UCT is running this script" instead of the reason.
  const supplied = scriptSupplyFor(def, list, inputs, ctx, computeFor)
  if (supplied.refused) return errorColumns(def, supplied.refused.guard, supplied.refused.message)
  if (supplied.pending) return {}
  const { data, reads, noData, unserved } = supplied
  // (whether the newest bar is forming joins the key: a drawing written on it is marked by it, gap #2)
  const forming = ctx && typeof ctx.newestBarIsForming === 'boolean' ? ctx.newestBarIsForming : null
  // ⭐⭐ (2026-12-21) the chart's own symbol, the run's `bar.ticker`. It is part of what a run answers, so it is part of the
  // key: two symbols whose bars agree at both ends never share a run.
  const ticker = scriptTicker(ctx && ctx.sym)
  const key = `${def.id}|${hashText(source)}|${barsKey(list)}|${JSON.stringify(inputs || {})}|${columnKey(data)}|${reads.sig}|f:${forming}|s:${ticker}`
  const hit = memo.get(key)
  if (hit && hit.state === 'done') return hit.error ? errorColumns(def, hit.error.code, hit.error.message) : hit.columns
  if (hit) return pendingPicture(paneOf(def, inputs, ctx), list)
  const entry = { state: 'pending' }
  memo.set(key, entry)
  if (memo.size > MEMO_MAX) memo.delete(memo.keys().next().value)
  if (!_install) {
    entry.state = 'done'
    entry.error = { code: SCRIPT_SANDBOX_FAILED_GUARD, message: 'a JavaScript indicator is drawn on the chart, and this view does not run one' }
    return errorColumns(def, entry.error.code, entry.error.message)
  }
  const client = (workerLost.get(key) || 0) < SANDBOX_WORKER_TRIES ? workerClient() : null
  if (client) {
    const pane = paneOf(def, inputs, ctx)
    // ⛔ a waiting run gives way only to a newer one of the SAME chart picture (a new bar, a moved setting), never to the
    // same instance on another symbol or timeframe: the binder prepares neighbours under the instance's own pane
    // (`binder.js`, `prepare`), and one of those must not take the visible chart's place in the queue
    const slot = JSON.stringify([ctx && ctx.hostPane, def.id, ctx && ctx.sym, ctx && ctx.tf])
    client.run({ pane: slot, n: list.length, source, bars: _install.pack(list), inputs: inputs || {}, data, ticker,
      reads: reads.supply ? { symbols: reads.supply.symbols, timeframes: reads.supply.timeframes } : null,
      read: reads.supply ? reads.supply.read : null }).then((a) => {
      // a newer run of this pane took its place, or the worker is gone: the key is asked again (then on the page)
      if (a.unavailable) { if (workerLost.size > 4 * MEMO_MAX) workerLost.clear(); workerLost.set(key, (workerLost.get(key) || 0) + 1) }
      if (a.superseded || a.unavailable) memo.delete(key)
      else { entry.state = 'done'; if (a.error) { entry.error = a.error; fitAfterStop(def, inputs, ctx, list.length, a.error) } else landed(a); if (entry.columns) rememberPicture(pane, list, entry.columns) }
      if (!a.superseded) notifyColumnsLanded()
    })
    return pendingPicture(pane, list)
  }
  const finish = (S) => {
    try {
      landed(S.run(S.Q, source, { bars: list, inputs: inputs || {}, data, ticker, ...(reads.supply ? { reads: reads.supply } : {}) }))
    } catch (e) {
      entry.error = e instanceof S.ScriptLaneError ? { code: e.code, message: e.message, ...(Number.isInteger(e.reached) ? { reached: e.reached } : {}) }
        : { code: 'script:runtime', message: String((e && e.message) || e) }
      fitAfterStop(def, inputs, ctx, list.length, entry.error)
    }
    entry.state = 'done'
  }
  function landed(r) {
    // ⚰️ (gap #2) this read `def.outputs`, a field only the tests' documents carry: a STORED script document (whose
    // outputs are its `plots`) kept none of its columns. The keys are the plots that hold a column (`scriptColumnKeysOf`).
    const want = scriptColumnKeysOf(def)
    const columns = {}
    for (const k of want) if (r.columns[k]) columns[k] = r.columns[k]
    const missing = want.filter((k) => !r.columns[k])
    entry.columns = missing.length
      ? withColumnErrors(columns, Object.fromEntries(missing.map((k) => [k, { guard: 'script:output-missing',
        message: `the script does not return an output named \`${k}\`` }])))
      : columns
    // (2026-12-22) `breadth`: UCT's own counts a ported program read this run, said on its strip (`externalReadNotices`)
    const breadth = r.meta && Array.isArray(r.meta.breadth) ? r.meta.breadth : []
    // (2026-12-22) `gapBlank`: the run asked `bar.earnings().gap` on a chart of weeks or months, where it is left blank
    const gapBlank = !!(r.meta && r.meta.gapBlank === true) && !noData.includes(EARNINGS_GAP_READ)
    const blank = gapBlank ? [...noData, EARNINGS_GAP_READ] : noData
    const off = gapBlank ? { ...unserved, [EARNINGS_GAP_READ]: OTHER_SYMBOL_REFUSAL.FINANCIAL_TIMEFRAME } : unserved
    const notes = reads.notes || []
    // (2026-12-31) a series (never an event read: a stock with no report on these bars is no fault) that holds nothing here
    const bare = readsWithoutValues(def.compute && def.compute.data, data).filter((t) => !/^EV-/.test(t) && !blank.includes(t))
    if (blank.length || bare.length || breadth.length || notes.length) {
      withOtherSymbolReport(entry.columns, { served: breadth, notes, refused: [...blank.map((t) => (off[t]
        ? { ticker: t, code: off[t], reason: timeframeReadSentence(t, ctx && ctx.tf) }
        : { ticker: t, code: OTHER_SYMBOL_REFUSAL.NO_BARS, reason: missingReadSentence(t, noDataWhyOf(t, ctx)) })),
      ...bare.map((t) => ({ ticker: t, code: OTHER_SYMBOL_REFUSAL.NO_BARS, reason: emptyReadSentence(t) }))] })
    }
    // (2026-12-24) a window longer than these bars, said by the run itself: the chart asks for older ones (`olderBars.js`)
    if (r.meta && r.meta.reach) withScriptReach(entry.columns, r.meta.reach)
    // ⭐⭐ (gap #2) its drawings ride the record as a run's do (`runtime/runtimeObjects.js`): the binder draws them
    const drawn = scriptObjectsPayload(r.drawings, { barCount: list.length, forming, dropped: r.dropped, kept: DRAWING_BOUNDS.maxDrawings })
    if (drawn) withRuntimeObjects(entry.columns, drawn)
    Object.defineProperty(entry.columns, FINISHED, { value: true, enumerable: false, configurable: true })
  }
  if (_sandbox) {
    finish(_sandbox)                     // loaded: the run is synchronous and bounded by its deadline
    return entry.error ? errorColumns(def, entry.error.code, entry.error.message) : entry.columns
  }
  const load = () => _install.load().then((S) => { sandboxLoaded(S); finish(S); notifyColumnsLanded() })
  load().catch((e) => {
    _loadFailures += 1
    const refuse = (err) => {
      entry.error = { code: SCRIPT_SANDBOX_FAILED_GUARD, message: `the script sandbox could not load (${(err && err.message) || err})` }
      entry.state = 'done'
      notifyColumnsLanded()
    }
    if (_loadFailures > 1) return refuse(e)
    // once more, after a moment: a load can fail for a reason that passes (a dropped chunk, a busy tab)
    setTimeout(() => { load().catch((e2) => { _loadFailures += 1; refuse(e2) }) }, SANDBOX_RETRY_MS)
  })
  return {}
}

// ⭐⭐ (2026-12-31, relative_strength-027) A FINISHED RUN WITH NO COLUMN IS FINISHED. A program of labels and lines whose only
// output is a fixed level (`hline`: the chart holds no column for one) answers an empty record, the very shape of a run
// not done yet. ⚰️ "Still calculating. It appears when that finishes." stood over it for good.
// A mark on the record itself: a pane's copy of it (`nativeRegistry.partColumns`) keeps it.
const FINISHED = Symbol('uct.scriptRunFinished')
/** Is this script document still computing for these columns? `{what, sentence}`, or null. */
export function scriptRunPendingOf(def, cols) {
  if (!def || !def.compute || def.compute.kind !== 'script' || !cols) return null
  if (Object.keys(cols).length !== 0 || cols[FINISHED] === true) return null
  // ⛔ (2026-12-12) a refused run has no column either: it is over, and says why (`jsLane/scriptStops.js`)
  if (Object.keys(columnErrors(cols)).length) return null
  return { what: 'values', sentence: SCRIPT_COMPUTING_SENTENCE }
}

/** For tests: forget every memoised run (the loaded sandbox is kept). */
export function resetScriptColumns() { memo.clear(); pictures.clear(); fitted.clear(); workerLost.clear(); _loadFailures = 0 }
/** For tests: forget the loaded sandbox too, so a load can be made to fail again. */
export function forgetScriptSandboxForTests() { _sandbox = null }
/** For tests and the warm path: load the sandbox now, so the next ask runs synchronously. */
export async function warmScriptLane() {
  if (!_install) throw new Error('the script sandbox is not installed (jsLane/install.js)')
  if (sandboxLoaded(await _install.load())) notifyColumnsLanded()
  return _sandbox
}
