// ⭐⭐ (2026-12-27) A LOOK INSIDE A JAVASCRIPT INDICATOR'S RUN, for the member who wrote or edited it.
//
// The Code tab runs the program AS TYPED on the chart's bars with the sandbox's `inspect` switch on (`jsRun.js`,
// `prelude.js` __LOG), and reads back, for any one bar:
//   · what every declared output drew there (or why it drew nothing);
//   · the value of every series the program named with `bar.set`;
//   · the lines `bar.log(...)` wrote on that bar.
// A run that STOPS still hands over what it logged and the bar it stopped on, which is usually the answer.
//
// ⭐⭐ (2026-12-27, later) THE LOOK READS WHAT THE CHART READS. When the program is drawn on the chart (the studio's
// preview, or the saved indicator being edited), the chart's engine says what it computes it with (`chart.scriptRuns`,
// `binder.scriptRuns`: its bars, its settings, and the context its reads are decided in), and this look hands the
// program AS TYPED the same supplies by the chart's own function (`scriptColumns.scriptSupplyFor`): another symbol, a
// higher timeframe, UCT data, the days inside a bar. ⚰️ Before, every one of those read empty here.
// ⛔ WHAT IT STILL CANNOT HAVE, SAID TO THE MEMBER: a read the typed program declares that the drawn one does not is not
// fetched until the edit is applied (`supplyNotes`); and with no run on the chart at all (`unsuppliedOf`) it runs on the
// chart's own bars only. Each is named instead of shown as the program's fault.
import { loadSandbox, runScript, ScriptLaneError } from '../../engine/jsLane/jsSandbox.js'
import { scriptSupplyFor, noDataWhyOf, readNotArrived, readLabel, readsWithoutValues } from '../../engine/scriptColumns'
import { minutesHeldNotesOf, scriptMinuteSupply } from '../../engine/scriptIntrabars.js'
import { CHECK_BARS, definitionFromScript } from '../authoring/jsScriptAnswer'
import { isPreviewInstanceId } from '../studio/chartPreview'
import { whyEmpty, emptyWords, valueText } from './barInspection'
import { readError } from '../authoring/handEdit'
import { notDrawnNote } from '../studio/scriptCodeWords'
import { resolveUses } from '../authoring/usedIndicators.js'

/** How many log lines one list shows before "Show all". */
export const LOG_PAGE = 30

const DRAWN_ONLY = Object.freeze({
  hline: 'A level that follows a setting: the same on every bar.',
  fill: 'Shading between two outputs: it has no number of its own.',
})
const YES_NO = new Set(['marker', 'background', 'barcolor'])

/** The reads this look cannot supply that the program uses, as sentences (none: []). */
export function unsuppliedOf(meta, source) {
  const said = []
  const data = Array.isArray(meta && meta.data) ? meta.data : []
  const symbols = Array.isArray(meta && meta.symbols) ? meta.symbols : []
  const timeframes = Array.isArray(meta && meta.timeframes) ? meta.timeframes : []
  if (data.length) said.push(`UCT data (${data.join(', ')})`)
  if (symbols.length) said.push(`other symbols (${symbols.join(', ')})`)
  if (timeframes.length) said.push(`higher timeframes (${timeframes.join(', ')})`)
  if (/\bbar\s*\.\s*intrabars\s*\(/.test(String(source || ''))) said.push('the days or minutes inside a bar')
  if (!said.length) return []
  return [`This look runs on the chart’s own bars only. It does not fetch ${said.join(', or ')}, so those read empty here and anything built from them is empty. On the chart they are filled.`]
}

/** The chart's own run of the program this look is about: the studio's preview when it is drawn, else the saved
 *  indicator being edited (`defId`), else null. `{instanceId, defId, registry, bars, inputs, ctx}` (`binder.scriptRuns`). */
export function chartRunOf(chart, defId = null) {
  let runs = []
  try { runs = chart && typeof chart.scriptRuns === 'function' ? chart.scriptRuns() || [] : [] } catch { runs = [] }
  const usable = runs.filter((r) => r && Array.isArray(r.bars) && r.bars.length && typeof r.ctx === 'function'
    && r.registry && typeof r.registry.computeFor === 'function')
  return usable.find((r) => isPreviewInstanceId(r.instanceId)) || (defId ? usable.find((r) => r.defId === defId) : null) || null
}

const WAITING = 'A read this program uses is not loaded on the chart yet. If you just added it, press Apply and it is fetched; until then it reads empty here.'

const USES_DECLARED = /\buses\s*:/
/**
 * (2026-12-29) The copies of the saved indicators `source` uses (`usedIndicators.js`: the answer its check was just
 * given is held, so a look after a check asks the server nothing). None when it uses none, or they cannot be had: the
 * look then reads them empty, as the check's own error already told the member why. Never throws.
 */
async function copiesOf(Q, source, bars, ticker) {
  if (!USES_DECLARED.test(String(source || ''))) return []
  try {
    const meta = runScript(Q, source, { bars: (bars || []).slice(-1), data: {}, ticker }).meta
    if (!Array.isArray(meta.uses) || !meta.uses.length) return []
    const got = await resolveUses(meta.uses)
    return got.ok ? got.uses : []
  } catch {
    return []
  }
}

/**
 * (2026-12-29) A saved PROGRAM this one uses is run HERE, on the page, for a look: its copy document
 * (`scriptUses.js::definitionOfUse`) on the look's own bars at the settings it was saved with. The chart runs it in its
 * worker and answers "still running" first; a look is one answer, and its bars are few. A copy that stops says so by
 * throwing, which the supply turns into "This indicator uses <name>: ..." (`scriptColumns.js::usesColumns`).
 */
const isCopyOfProgram = (d) => !!d && !!d.compute && d.compute.kind === 'script' && String(d.id).startsWith('__script-use:')
function copyColumns(Q, d, bars, inputs, ticker, ctx, computeFor) {
  const key = d.plots[0].key
  // (2026-12-29) and what the copy reads beyond these bars is the chart's own supply for its document; while one of
  // them is still loading it hands nothing, and the look says a read is not loaded yet (`WAITING`)
  const got = scriptSupplyFor(d, bars, inputs || {}, ctx, computeFor)
  if (got.pending) return {}
  if (got.refused) throw new Error(got.refused.message)
  const col = runScript(Q, d.compute.source, { bars, inputs: inputs || {}, data: got.data || {}, ticker,
    ...(got.reads && got.reads.supply ? { reads: got.reads.supply } : {}) }).columns[key]
  if (!col) throw new Error(`it no longer returns an output named ${key}`)
  return { [key]: col }
}

/** What the chart hands the typed program: `{bars, inputs, data, reads, notes}`, or null when the chart runs nothing
 *  this look can stand on (the look then runs on the chart's own bars, and says so). Never throws. */
function chartSupply(Q, source, run, maxBars, ticker, copies = []) {
  try {
    const bars = run.bars.slice(-maxBars)
    // the declaration, as the sandbox reads it (one bar is enough: it is read before any bar is)
    const meta = runScript(Q, source, { bars: bars.slice(-1), data: {}, ticker }).meta
    const declared = Array.isArray(meta.data) ? meta.data.filter((t) => typeof t === 'string') : []
    const def = definitionFromScript({ source, data: declared }, { ...meta, usesResolved: copies }, { id: run.defId || 'u_look' })
    const mine = new Set(Object.keys(meta.inputs || {}))
    const inputs = Object.fromEntries(Object.entries(run.inputs || {}).filter(([k]) => mine.has(k)))
    const ctx = run.ctx() || {}
    // (a look at the newest bars of a longer chart no longer starts at the symbol's first bar: `scriptColumnsFor`)
    const at = { ...ctx, hostPane: undefined, ...(bars.length < run.bars.length ? { historyFromListing: false } : {}) }
    // (2026-12-29) a copy INSIDE a copy is a program's copy too: every layer is run here, never left to the worker
    const compute = (d, b, i, c) => (isCopyOfProgram(d)
      ? copyColumns(Q, d, b, i, ticker, c, compute)
      : run.registry.computeFor(d, b, i, c))
    const got = scriptSupplyFor(def, bars, inputs, at, compute)
    const minutes = scriptMinuteSupply(def, at.lowerTf, at.tf, inputs)          // (2026-12-31) the minutes inside each bar still loading
    if (got.pending || (minutes && minutes.pending)) return { bars, inputs, data: {}, reads: null, notes: [WAITING] }
    if (got.refused) return { bars, inputs, data: {}, reads: null, notes: [`The chart cannot hand this program one of its reads, so it reads empty here: ${got.refused.message}`] }
    const notes = []
    const off = Object.keys(got.unserved || {})
    const none = (got.noData || []).filter((t) => !off.includes(t))
    // (2026-12-28) a read the server gave a reason for says it, in the server's words; the rest are named together
    const told = none.filter((t) => noDataWhyOf(t, at))
    for (const t of told) notes.push(`${noDataWhyOf(t, at)}. It reads empty here.`)
    const bare = none.filter((t) => !told.includes(t))
    if (bare.length) notes.push(`UCT holds no data for ${bare.map(readLabel).join(', ')} on this chart, so ${bare.length === 1 ? 'it reads' : 'they read'} empty.`)
    if (off.length) notes.push(`${off.map(readLabel).join(', ')} ${off.length === 1 ? 'is' : 'are'} not served on this chart’s timeframe, so ${off.length === 1 ? 'it reads' : 'they read'} empty.`)
    // (2026-12-31) a read that arrived with nothing on these dates is said too (a blank pane explains nothing)
    const blank = readsWithoutValues(declared, got.data).filter((t) => !off.includes(t) && !(got.noData || []).includes(t))
    if (blank.length) notes.push(`${blank.map(readLabel).join(', ')} ${blank.length === 1 ? 'has' : 'have'} no value on any bar here, so ${blank.length === 1 ? 'it reads' : 'they read'} empty.`)
    // (2026-12-31) the minutes inside each bar go back months, not years: from which day, over all the chart's bars
    notes.push(...minutesHeldNotesOf(def, run.bars, at.lowerTf, at.tf, ticker))
    return { bars, inputs, data: got.data || {}, reads: (got.reads && got.reads.supply) || null, notes, late: none.some((t) => readNotArrived(t, at)) }
  } catch {
    return null     // a program that does not even declare cleanly is the run's own error, below, on the chart's bars
  }
}

/**
 * ⭐ (2026-12-28) WHAT THE CHART COULD NOT HAND THE PROGRAM IT DRAWS, as sentences: a read with no data (with the
 * server's own reason), a read this timeframe does not serve, a read the chart refuses. The Code tab says them under
 * its status once a program is applied, so an empty pane is explained where the member is looking; the same sentences
 * "Look inside a bar" ends on (`chartSupply`, one decision). `{pending: true, notes: []}` while a read is still on its
 * way or the chart has not drawn the program yet (ask again), else `{pending: false, notes}`. Never throws.
 * ⭐ (2026-12-29) AND WHERE THE CHART DID NOT DRAW IT AT ALL, THAT IS THE ANSWER: the chart's own last word on this very
 * text (`run.said`, `binder.scriptRuns`) is a stop, so the one note is its sentence (`notDrawnNote`) and `notDrawn` is
 * true; while that run is still in the worker the answer is pending. ⚰️ The Code tab said "Applied. It is drawn on your
 * chart now." over an empty pane (a program reading 60-minute bars on a daily chart), and gave no reason.
 */
export async function readNotesOf(source, chart, { maxBars = CHECK_BARS, defId = null } = {}) {
  try {
    const run = chartRunOf(chart, defId)
    if (!run) return { pending: true, notes: [] }
    const said = run.said && run.said.source === source ? run.said : null
    if (said && said.pending) return { pending: true, notes: [] }
    if (said && said.stop && typeof said.stop.sentence === 'string' && said.stop.sentence) {
      return { pending: false, notes: [notDrawnNote(said.stop.sentence)], notDrawn: true }
    }
    const Q = await loadSandbox()
    const ticker = chart && (typeof chart.symbol === 'string' ? chart.symbol : chart.ctx && chart.ctx.sym)
    const fed = chartSupply(Q, source, run, maxBars, ticker, await copiesOf(Q, source, run.bars, ticker))
    if (!fed) return { pending: false, notes: [] }
    const waiting = fed.notes.length === 1 && fed.notes[0] === WAITING
    // (2026-12-31) a read that failed is asked for again by the chart: so is this, and only then is it said
    return { pending: waiting || !!fed.late, notes: waiting ? [] : fed.notes }
  } catch {
    return { pending: false, notes: [] }
  }
}

/**
 * Run `source` on the chart's bars and keep everything a member can look at.
 * `{ok: true, bars, outputs: [{key, title, type}], columns, named, logs, logsDropped, notes}` or
 * `{ok: false, error: {message, line}, bars, logs, logsDropped, stoppedAt}`.
 */
export async function lookInside(source, chart, { maxBars = CHECK_BARS, defId = null } = {}) {
  let bars = (chart && Array.isArray(chart.bars) ? chart.bars : []).slice(-maxBars)
  try {
    const Q = await loadSandbox()
    const ticker = chart && (typeof chart.symbol === 'string' ? chart.symbol : chart.ctx && chart.ctx.sym)
    const run = chartRunOf(chart, defId)
    const fed = run ? chartSupply(Q, source, run, maxBars, ticker, await copiesOf(Q, source, run.bars, ticker)) : null
    if (fed) bars = fed.bars                 // the bars the chart computes it on (another timeframe's, for a framed one)
    const r = runScript(Q, source, fed
      ? { bars, inputs: fed.inputs, data: fed.data, ...(fed.reads ? { reads: fed.reads } : {}), ticker, inspect: true }
      : { bars, data: {}, ticker, inspect: true })
    const seen = r.inspect || {}
    const outputs = Object.entries(r.meta.outputs || {}).map(([key, o]) => ({
      key, type: String((o && o.type) || 'line'), title: typeof (o && o.label) === 'string' && o.label.trim() ? o.label.trim() : key,
      ...(o && o.names && typeof o.names === 'object' ? { names: o.names } : {}),
      ...(Number.isInteger(o && o.offset) && o.offset ? { offset: o.offset } : {}),
      ...(typeof (o && o.price) === 'number' && Number.isFinite(o.price) ? { price: o.price } : {}),
    }))
    return { ok: true, bars, outputs, columns: r.columns, alerts: r.alerts || {}, named: seen.named || {}, logs: seen.logs || {},
      logsDropped: seen.logsDropped || 0, notes: fed ? fed.notes : unsuppliedOf(r.meta, source), fed: !!fed }
  } catch (e) {
    const seen = (e && e.inspect) || {}
    const text = e instanceof ScriptLaneError ? `${e.code}: ${e.message}` : String((e && e.message) || e)
    return { ok: false, error: readError(text), bars, logs: seen.logs || {}, logsDropped: seen.logsDropped || 0,
      stoppedAt: Number.isInteger(seen.stoppedAt) ? seen.stoppedAt : null }
  }
}

/**
 * One bar of a look: `{values: [{name, kind: 'output'|'series', type, text, empty}], logs: [line]}`. `text` is the value
 * as a member reads it; `empty` is the sentence for a value that is not there (and `text` is then '').
 */
export function readJsBar(look, index, { dateOf = null } = {}) {
  if (!look || !look.ok) return { values: [], logs: [] }
  const row = (name, kind, type, column, names = null) => {
    if (kind === 'output' && DRAWN_ONLY[type]) return { name, kind, type, text: '', empty: DRAWN_ONLY[type] }
    const why = whyEmpty(column, index)
    if (why) {
      // a yes/no output with nothing on this bar is simply "no", which is what the member wants to read
      if (kind === 'output' && YES_NO.has(type) && why.code !== 'not-run') return { name, kind, type, text: 'no', empty: null }
      return { name, kind, type, text: '', empty: emptyWords(why, { dateOf, index }) }
    }
    const v = column[index]
    if (kind === 'output' && type === 'marker') return { name, kind, type, text: v ? 'yes' : 'no', empty: null }
    const named = names && Number.isInteger(v) && typeof names[String(v)] === 'string' ? ` (${names[String(v)]})` : ''
    return { name, kind, type, text: `${valueText(v)}${named}`, empty: null }
  }
  const values = [
    ...look.outputs.map((o) => ({
      // a fixed level is its price on every bar
      ...(o.type === 'hline' && o.price !== undefined ? { name: o.title, kind: 'output', type: o.type, text: valueText(o.price), empty: null }
        : row(o.title, 'output', o.type, look.columns[o.key], o.names || null)),
      key: o.key, ...(o.offset ? { offset: o.offset } : {}) })),
    ...Object.keys(look.named).map((name) => row(name, 'series', 'series', look.named[name])),
  ]
  const logs = Array.isArray(look.logs[index]) ? look.logs[index] : []
  return { values, logs }
}

/** Every bar that logged, newest first: `[{index, lines}]`. */
export function logList(look) {
  if (!look || !look.logs) return []
  return Object.keys(look.logs).map(Number).filter((i) => Number.isInteger(i) && Array.isArray(look.logs[i]) && look.logs[i].length)
    .sort((a, b) => b - a).map((index) => ({ index, lines: look.logs[index] }))
}
