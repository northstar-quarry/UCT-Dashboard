// app/src/components/chart/engine/__tests__/generatedParity/twoEngines.js
//
// ─── ONE PINE SCRIPT, BOTH PINE ENGINES, EVERY BAR ──────────────────────────────────────────
//
// The formula translator (`ast/pine.js` + `ast/interpret.js`) and the bar-by-bar lane (`runtime/`) are asked the same
// script through the member's own door (`memberPaneDefinition`): once as production decides, once with the runtime lane
// forced (`__forceRuntimeLaneForTests`, the vendor harness's seam). Each document is then computed by its lane's own
// compute, and the answers are held to each other, value by value and drawing by drawing.
//
// ⛔ A REFUSAL IS NOT A DISAGREEMENT. A script one engine refuses is counted (`one-engine`), never compared. A bar an
// engine withholds BY NAME (`withheldBarsReport`, the runtime warm-up curtain) is skipped on that bar only. Everything
// else that differs is a disagreement: at least one of the two engines is wrong.
import {
  memberPaneDefinition, __forceRuntimeLaneForTests,
} from '../../../builder/memberPane/memberPaneDefinition'
import { astLaneColumns, columnErrors, withheldBarsReport, chartClockReport, RUNTIME_ERROR_GUARD } from '../../astColumns'
import {
  computeRuntimeColumns, runtimeWarmupOf, resetRuntimeSessions, RUNTIME_REQUEST_WITHHELD_KEY,
} from '../../runtime/runtimeColumns'
import { runtimeObjectsOf, runtimeObjectsWithheldOf } from '../../runtime/runtimeObjects'
import { hostObjectRun, hostObjectReaderOpts } from '../../hostObjects'
import { toRenderState } from '../../objectRenderState'
import { plotOwnTitlesOf } from '../../pinePresentation'

/** ⭐ THE TOLERANCE: the existing parity rails' (`ratchetServedScripts.test.js`, `runHalfObjectRail.js`: REL 1e-9),
 *  and NOT their floor of 1, which would hide any error at all on a price of 0.0001: here the floor is
 *  1e-9 of the largest value the same plot takes on these bars. Never wider than theirs on a price above 1. */
export const REL = 1e-9

const isNum = (v) => typeof v === 'number' && Number.isFinite(v)
const scaleOf = (a, b) => {
  let m = 0
  for (let i = 0; i < a.length; i += 1) {
    if (isNum(a[i]) && Math.abs(a[i]) > m) m = Math.abs(a[i])
    if (isNum(b[i]) && Math.abs(b[i]) > m) m = Math.abs(b[i])
  }
  return m
}
/** Same value? `na`, a hole and an infinity all draw nothing, and are one answer. */
export function sameValue(x, y, scale) {
  if (!isNum(x) || !isNum(y)) return !isNum(x) && !isNum(y)
  if (x === y) return true
  return Math.abs(x - y) <= REL * Math.min(Math.max(Math.abs(x), Math.abs(y), scale), Math.max(1, scale))
}

/** The document one engine builds for a script, or why it does not. */
export function definitionOn(engine, source) {
  __forceRuntimeLaneForTests(engine === 'runtime')
  try {
    const d = memberPaneDefinition({ source, id: 'u_gen', name: 'gen' })
    if (!d || !d.ok) return { ok: false, guard: (d && d.guard) || null, reason: (d && d.reason) || 'refused' }
    const kind = d.definition.compute.kind
    if (engine === 'runtime' && kind !== 'runtime') return { ok: false, guard: 'not-runtime', reason: kind }
    return { ok: true, kind, definition: d.definition }
  } catch (err) {
    return { ok: false, threw: true, guard: 'threw', reason: String((err && err.stack) || err).slice(0, 600) }
  } finally { __forceRuntimeLaneForTests(false) }
}

/** `runtime.error` conditions and unread clocks are named refusals, as `computeHeadless` words them. */
export function answerOf(definition, bars, ctx = {}) {
  const c = { tf: 'D', newestBarIsForming: false, historyFromListing: true, ...ctx }
  const kind = definition.compute.kind
  let cols
  try {
    if (kind === 'runtime') {
      resetRuntimeSessions()
      cols = computeRuntimeColumns(definition, bars, c, { incremental: false, now: () => 0 })
    } else {
      if ((definition.meta || {}).runtimeErrors) return { ok: false, guard: RUNTIME_ERROR_GUARD, reason: 'own runtime.error checks' }
      cols = astLaneColumns(definition, bars, {}, c)
    }
  } catch (err) {
    return { ok: false, guard: (err && err.guard) || (err && err.name) || 'threw', reason: String((err && err.message) || err).slice(0, 300),
      threw: !(err && (err.guard || err.name === 'runtime.error')) }
  }
  const errors = columnErrors(cols) || {}
  const masks = withheldBarsReport(cols) || {}
  const warm = kind === 'runtime' ? runtimeWarmupOf(cols) : null
  // the newest bar a higher-timeframe request cannot know yet, withheld by name (`headlessCompute.js` reads it the same way)
  const newest = cols[RUNTIME_REQUEST_WITHHELD_KEY] || null
  const clock = kind === 'runtime' ? null : chartClockReport(cols)
  const whole = new Set((clock && clock.withheld ? clock.withheld : []).flatMap((w) => (w.plots || []).filter((p) => !(masks[p] && masks[p][w.code]))))
  const titles = plotOwnTitlesOf(definition)
  const plots = {}
  const declined = {}
  for (const p of definition.plots || []) {
    if (!p || p.hidden || p.style === 'hlines' || !titles.has(p.key)) continue
    const col = cols[p.key]
    const title = titles.get(p.key)
    if (errors[p.key] || whole.has(p.key) || !(col && typeof col.length === 'number')) { declined[title] = errors[p.key] || 'withheld'; continue }
    const skip = new Uint8Array(bars.length)
    for (const m of Object.values(masks[p.key] || {})) for (let i = 0; i < m.length; i += 1) if (m[i]) skip[i] = 1
    if (warm && warm.withheldBars > 0) for (let i = 0; i < Math.min(warm.withheldBars, bars.length); i += 1) skip[i] = 1
    if (newest) skip[bars.length - 1] = 1
    plots[title] = { values: Array.from(col), skip }
  }
  return { ok: true, kind, plots, declined, drawings: drawingsOf(definition, cols, bars, c) }
}

const DRAWN = ['lines', 'labels', 'boxes', 'polylines', 'fills', 'tables']
/** What the chart's ONE renderer reads (`toRenderState`), per family, in creation order, without the engines' own ids.
 *  Null when the document carries no drawings or withholds them by name. */
function drawingsOf(definition, cols, bars, ctx) {
  let live = null
  if (definition.compute.kind === 'runtime') {
    if (runtimeObjectsWithheldOf(cols)) return null
    const ro = runtimeObjectsOf(cols)
    live = ro ? ro.live : null
  } else if (definition.objects) {
    // ⛔ a document that says on the chart that some of its drawings are missing is not a wrong picture; it is a named gap
    if (((definition.meta || {}).disclosures || []).some((d) => d.name === 'Drawings' && /not drawn|supported yet|incomplete|not shown/.test(d.note))) return null
    const out = hostObjectRun(definition, bars, hostObjectReaderOpts(ctx, {}))
    if (!out || (out.run.status && out.run.status !== 'ok') || Object.keys(out.run.withheldBy || {}).length) return null
    live = out.run.live
  }
  if (!live) return null
  const state = toRenderState(live, { bars, tf: ctx.tf })
  const out = {}
  for (const k of DRAWN) if (Array.isArray(state[k]) && state[k].length) out[k] = state[k].map(plain)
  return out
}
const IDS = new Set(['id', 'key', 'handle', 'site', 'siteKey', 'createdSeq', 'seq', 'z', 'order', 'op', 'line1', 'line2'])
function plain(v) {
  if (Array.isArray(v)) return v.map(plain)
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.keys(v).sort().filter((k) => !IDS.has(k) && v[k] !== undefined && v[k] !== null).map((k) => [k, plain(v[k])]))
  }
  return typeof v === 'number' && !Number.isFinite(v) ? null : v
}
function firstDrawingDifference(a, b, at = '') {
  if (typeof a === 'number' && typeof b === 'number') return sameValue(a, b, 0) ? null : { at, a, b }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return { at: `${at}.length`, a: a.length, b: b.length }
    for (let i = 0; i < a.length; i += 1) { const d = firstDrawingDifference(a[i], b[i], `${at}[${i}]`); if (d) return d }
    return null
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) { const d = firstDrawingDifference(a[k], b[k], `${at}.${k}`); if (d) return d }
    return null
  }
  return a === b ? null : { at, a, b }
}

/** Every disagreement between two answers over the same bars: the first bar of each plot, and the first drawing. */
export function differences(a, b, { from = 0, shift = 0, drawings = true } = {}) {
  const out = []
  let bars = 0
  for (const [title, pa] of Object.entries(a.plots)) {
    const pb = b.plots[title]
    if (!pb) continue
    const vb = shift ? pb.values.slice(shift) : pb.values
    const sb = shift ? pb.skip.slice(shift) : pb.skip
    const n = Math.min(pa.values.length, vb.length)
    const scale = scaleOf(pa.values.slice(0, n), vb.slice(0, n))
    let first = -1
    let count = 0
    for (let i = from; i < n; i += 1) {
      if (pa.skip[i] || sb[i]) continue
      bars += 1
      if (!sameValue(pa.values[i], vb[i], scale)) { count += 1; if (first < 0) first = i }
    }
    if (first >= 0) out.push({ plot: title, bar: first, count, a: pa.values[first], b: vb[first] })
  }
  if (drawings && a.drawings && b.drawings) {
    const d = firstDrawingDifference(a.drawings, b.drawings)
    if (d) out.push({ drawing: d.at, a: d.a, b: d.b })
  }
  return { differences: out, bars }
}

/** ⭐ The whole question for one script on one bar set. */
export function compareEngines(source, bars, ctx = {}, built = null) {
  const host = built ? built.host : definitionOn('host', source)
  const run = built ? built.run : definitionOn('runtime', source)
  if (host.threw || run.threw) return { status: 'crash', reason: (host.threw ? host : run).reason }
  if (!host.ok && !run.ok) return { status: 'refused', host, run }
  // production drew it on the bar-by-bar lane: there is one engine's answer, not two
  if (!host.ok || !run.ok || host.kind !== 'ast') return { status: 'one-engine', host, run }
  const a = answerOf(host.definition, bars, ctx)
  const b = answerOf(run.definition, bars, ctx)
  if (a.threw || b.threw) return { status: 'crash', reason: (a.threw ? a : b).reason }
  if (!a.ok || !b.ok) return { status: 'one-engine', host: a.ok ? host : a, run: b.ok ? run : b }
  const d = differences(a, b)
  return { status: d.differences.length ? 'differ' : (d.bars || (a.drawings && b.drawings) ? 'same' : 'nothing-compared'), ...d,
    drew: !!(a.drawings && b.drawings && Object.keys(a.drawings).length) }
}
