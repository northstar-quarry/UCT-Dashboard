// app/src/components/chart/builder/pineTranslate/pineTranslateProof.js
//
// ⭐⭐ A TRANSLATED PINE SCRIPT IS SERVED ONLY WHERE IT IS PROVEN EQUAL (2026-12-12, "beat Deepvue" item 1).
//
// A pasted Pine script the bar-by-bar engine refuses is translated by the model into the UCT JavaScript lane
// (`api/services/pine_translate.py`). Nothing it computes reaches a member until this module has held it, OUTPUT BY
// OUTPUT, to one of two references:
//
//   engine        the bar-by-bar engine's own values for that output, from a PARTIAL run of the original script (the
//                 refused statements neutralised by the census's own peel, `census_peel.mjs`), on every bar of every
//                 reference bar set, at the default settings AND at a changed value of every numeric and on/off setting.
//                 An output is a reference only when NOTHING the peel changed can reach it, asked twice, independently:
//                 the source taint (`pineSourceFacts.taintOf`) and a second peel whose neutralised bindings hold another
//                 number (a column that moves between the two runs depends on what was peeled);
//   tradingview   TradingView's own captured values for that output (`tests/fixtures/vendor/harness`, the same captures
//                 the vendor harness grades the engine with), on the capture's bars, under the harness's own tolerance.
//
// ⛔ An output with neither proof is REFUSED BY NAME and never drawn: the served program (`servedProgram`) drops it from
// the declaration and from every bar's result, so a refused output cannot be shown by any host. Drawings (labels, boxes,
// lines, tables) and colours that change bar by bar have no comparison here yet: they are refused by name too (the
// drawing calls do nothing; a per-bar colour falls back to the output's one declared colour, and that is said).
// ⛔ The served program is RUN AGAIN after it is built and its columns must be the proven columns, value for value.
// ⛔ NEVER THROWS out of `prove`: anything unexpected is a refusal of the whole translation, by name.
import { memberPaneDefinition } from '../memberPane/memberPaneDefinition.js'
import { computeHeadless } from '../../engine/headlessCompute.js'
import { checkedOf, columnsFrom } from '../../engine/doorVerify/doorVerifyEntry.js'
import { statementSpanOf } from '../../../../../../tools/pine_coverage/census_peel.mjs'
import { coloursAgree, normalizeColor } from '../../../../../../tools/vendor_harness/compare.mjs'
import { paintColoursFor, paintRenderColours } from '../../engine/binder.js'
import { bindingKey } from '../../engine/pool.js'
import { runScript, ScriptLaneError, MAX_BARS as JS_MAX_BARS } from '../../engine/jsLane/jsRun.js'
import { drawingStatementsOf, inputsOf, outputsOf, taintOf } from './pineSourceFacts.js'
import { hostObjectReaderOpts, hostObjectRun } from '../../engine/hostObjects.js'
import { headlessContextOf } from '../../engine/headlessCompute.js'
import { drawingLossOf } from '../memberPane/drawingLoss.js'

export const PROOF_ENGINE = 'engine'
export const PROOF_TRADINGVIEW = 'tradingview'
export const PROOF_STATIC = 'static'
/** The harness's own tolerance (`tools/vendor_harness/compare.mjs::tolerancePolicy`, pricescale 100). */
export const REL_TOL = 1e-9
export const ABS_TOL = 1e-8
export const PEEL_CAP = 120
const DEF_ID = 'u_pine-translate-proof'
/** The number a second peel's neutralised bindings hold (the first holds the census's `0.0`). */
const SENTINEL_B = '1234.5678'
const DRAWN_VALUE = new Set(['line', 'histogram', 'area', 'step', 'value', 'arrow'])
const PINE_VALUE = new Set(['plot', 'plotarrow'])
const PINE_MARK = new Set(['plotshape', 'plotchar'])

const LF = String.fromCharCode(10)
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

/** The census's binding rule (`coverageMapDoorCensus.measure.test.js::bindingNameOf`), the one peel. */
export function bindingNameOf(line) {
  const hash = line.indexOf('//')
  const bare = hash >= 0 ? line.slice(0, hash) : line
  const m = bare.match(
    /^(\s*)(?:(?:var|varip)\s+)?(?:(?:float|int|bool|string|color|line|label|box|table)\s+)?([A-Za-z_]\w*)\s*:?=(?!=)/)
  return m ? { indent: m[1], name: m[2] } : null
}

/** One door answer per program text (a proof asks about the same peeled program for every bar set and setting). */
const DOORS = new Map()
function door(source) {
  if (DOORS.has(source)) return DOORS.get(source)
  let pane
  try {
    pane = memberPaneDefinition({ source, id: DEF_ID, name: 'translation proof' })
  } catch (err) {
    pane = { ok: false, threw: String((err && err.message) || err).slice(0, 200) }
  }
  if (DOORS.size > 64) DOORS.delete(DOORS.keys().next().value)
  DOORS.set(source, pane)
  return pane
}
/** The most one peel may take, all its door calls together: past it the partial run is not a reference. */
export const PEEL_BUDGET_MS = 180000

const refusalLines = (pane, max) => [...new Set(((pane.translation && pane.translation.refusals) || [])
  .map((r) => (Number.isInteger(r.line) ? r.line : (r.at && Number.isInteger(r.at.line) ? r.at.line : null)))
  .filter((n) => n && n <= max))]

/** Does the engine serve `source` as it stands? (`{serves, lane, guard, reason}`): the translation's trigger. */
export function engineServes(source) {
  const pane = door(source)
  return { serves: !!pane.ok, lane: pane.ok ? (pane.lane || 'host') : null, guard: pane.guard || null,
    reason: pane.ok ? null : String(pane.reason || pane.threw || '').slice(0, 300) }
}

/** Apply recorded spans to `source`: the first line of a span keeps a binding's name as `name = <value>`, the rest blank. */
export function applySpans(source, spans, value = '0.0') {
  const work = String(source).split(/\r?\n/)
  for (const sp of spans) {
    for (let n = sp.start; n <= sp.end && n <= work.length; n += 1) {
      work[n - 1] = n === sp.start && sp.binding ? `${sp.binding.indent}${sp.binding.name} = ${value}` : ''
    }
  }
  return work.join(LF)
}

/**
 * THE PARTIAL RUN'S PROGRAM: peel the refused statements until the engine's host lane compiles it, recording every span.
 * `{ok, spans, steps, stuck}`; `ok` only when the final program is a host-lane document.
 */
export function peelToCompile(source, cap = PEEL_CAP, from = []) {
  const spans = [...from]
  let program = applySpans(String(source), spans)
  const started = Date.now()
  for (let step = 0; step < cap; step += 1) {
    if (Date.now() - started > PEEL_BUDGET_MS) return { ok: false, spans, steps: step, stuck: 'budget' }
    const pane = door(program)
    if (pane.threw) return { ok: false, spans, steps: step, stuck: 'threw' }
    if (pane.ok) {
      if (pane.lane && pane.lane !== 'host') return { ok: false, spans, steps: step, stuck: `lane:${pane.lane}` }
      return { ok: true, spans, steps: step, stuck: null }
    }
    const rows = program.split(/\r?\n/)
    const lines = refusalLines(pane, rows.length)
    if (!lines.length) return { ok: false, spans, steps: step, stuck: pane.guard || 'no-line' }
    let changed = false
    for (const n of lines) {
      const { start, end } = statementSpanOf(program, n, bindingNameOf)
      const binding = bindingNameOf(rows[start - 1] || '')
      const sp = { start, end, binding: binding ? { indent: binding.indent, name: binding.name } : null }
      const before = program
      const next = applySpans(program, [sp])
      if (next !== before) { spans.push(sp); program = next; changed = true }
    }
    if (!changed) return { ok: false, spans, steps: step, stuck: 'no-progress' }
  }
  return { ok: false, spans, steps: cap, stuck: 'cap' }
}

/**
 * A partial run whose RUN (not its compile) withholds some plots by name: those plot calls are peeled too, on every
 * bar set, until every set computes or nothing more can be taken out. Taking a plot call out changes no other value (a
 * plot has no effect but its own drawing; a handle it binds is tainted like any peeled binding). Mutates `peel`.
 */
export function peelRunRefusals(source, peel, sets, rounds = 8) {
  for (let r = 0; r < rounds && peel.ok; r++) {
    const program = applySpans(source, peel.spans, '0.0')
    const lines = new Set()
    for (const set of sets) {
      const e = engineColumns(program, set)
      if (e.skip) for (const l of e.lines || []) lines.add(l)
    }
    if (!lines.size) return peel
    const rows = String(source).split(/\r?\n/)
    let changed = false
    for (const l of lines) {
      if (peel.spans.some((sp) => l >= sp.start && l <= sp.end)) continue
      const { start, end } = statementSpanOf(program, l, bindingNameOf)
      const b = bindingNameOf(rows[start - 1] || '')
      peel.spans.push({ start, end, binding: b ? { indent: b.indent, name: b.name } : null, run: true })
      changed = true
    }
    if (!changed) return peel
    // what the taken-out plots leave refused (a `fill` of a plot handle) is peeled as any refusal is
    const again = peelToCompile(source, PEEL_CAP, peel.spans)
    Object.assign(peel, { ok: again.ok, spans: again.spans, steps: peel.steps + again.steps,
      stuck: again.ok ? null : `run-peel:${again.stuck}` })
  }
  return peel
}

/** The engine's outputs of a compiled program, each with its SOURCE LINE: `[{key, kind, line, title}]`, or null. */
function engineOutputs(pane) {
  const outs = ((pane.translation && pane.translation.outputs) || []).filter((o) => o && o.kind !== 'alertcondition')
  const rows = pane.rows || []
  if (rows.length < outs.length) return null
  const list = []
  for (let i = 0; i < outs.length; i++) {
    const o = outs[i]
    const r = rows[i]
    // ⛔ the row the engine computes must BE this output: a label that disagrees means the alignment is not known
    if (o.title && r.label && r.label !== o.title) return null
    list.push({ key: r.key, kind: o.kind, line: o.line, title: o.title || null })
  }
  return list
}

/** One program's columns on one bar set: `{columns, outputs}` or `{skip}`. */
function engineColumns(program, set) {
  const pane = door(program)
  if (!pane.ok || (pane.lane && pane.lane !== 'host')) return { skip: 'not-compiled' }
  const outputs = engineOutputs(pane)
  if (!outputs) return { skip: 'outputs-unaligned' }
  let out
  try {
    out = computeHeadless(checkedOf(pane.definition), set.bars, { tf: set.tf, symbol: set.symbol, events: true })
  } catch (err) {
    return { skip: 'compute-threw', why: String((err && err.message) || err).slice(0, 200) }
  }
  if (!out || !Array.isArray(out.outputs)) {
    // the run refuses whole when ONE plot is withheld (`headlessCompute`: never a partial result); it names the plots,
    // and their source lines let the partial run take those plot calls out too (`peelRunRefusals`)
    const keys = out && out.refusal && Array.isArray(out.refusal.plots) ? out.refusal.plots
      : (out && out.refusal && out.refusal.plots && typeof out.refusal.plots === 'object' ? Object.keys(out.refusal.plots) : [])
    const lines = keys.map((k) => (outputs.find((o) => o.key === k) || {}).line).filter(Number.isInteger)
    return { skip: (out && out.refusal && out.refusal.code) || 'refused', lines }
  }
  // ⭐ each paint's colour on every bar, through the binder's own `paintColoursFor` (the function the chart draws with,
  // the one the vendor harness grades), shifted as the chart draws it (`paintRenderColours`)
  const columns = columnsFrom(out)
  const keyed = new Map(Object.keys(columns).map((k) => [bindingKey('proof', k), columns[k]]))
  const n = set.bars.length
  const paints = (pane.definition.paints || []).map((p) => {
    const all = paintColoursFor(p, 'proof', keyed, n)
    return { kind: p.kind, line: p.line ?? null, colours: Array.isArray(all) ? paintRenderColours(p, all, n) : null }
  })
  return { columns, outputs, paints, drawings: engineDrawings(pane, set),
    levels: ((pane.translation.presentation || {}).levels) || [],
    fills: ((pane.translation.presentation || {}).fills) || [] }
}

const DRAWN_FAMILIES = new Set(['label', 'line', 'box', 'table'])

/** What the engine's own object program leaves on the chart after the last bar (the evaluation the chart's binder
 *  draws, `hostObjects.js::hostObjectRun`), or `{why}` when it is no reference: the door lost a drawing, a family this
 *  check does not compare, or a drawing placed by time. */
function engineDrawings(pane, set) {
  const def = pane.definition
  if (!def || !def.objects) return { live: [] }
  const lost = drawingLossOf(pane)
  const diag = (pane.translation && pane.translation.objectDiagnostics) || {}
  if (lost || diag.droppedOps > 0) return { why: 'the engine itself does not draw every drawing of the partial run' }
  try {
    const host = hostObjectRun(def, set.bars, hostObjectReaderOpts(headlessContextOf(def, { tf: set.tf, symbol: set.symbol }), undefined))
    if (!host || !host.run || !Array.isArray(host.run.live)) return { why: 'the engine\'s drawings could not be computed' }
    for (const o of host.run.live) {
      if (!o || !DRAWN_FAMILIES.has(o.family)) return { why: `a ${o && o.family} has no comparison yet` }
      if (o.props && o.props.xloc === 'bar_time') return { why: 'a drawing placed by time has no comparison yet' }
    }
    return { live: host.run.live.map((o) => ({ kind: o.family, props: o.props || {}, cells: o.cells || [] })) }
  } catch {
    return { why: 'the engine\'s drawings could not be computed' }
  }
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? Number(v.toPrecision(10)) : null)
const GEOMETRY = Object.freeze({ label: ['x', 'y'], line: ['x1', 'y1', 'x2', 'y2'], box: ['left', 'top', 'right', 'bottom'] })
const COLOURS = Object.freeze({ label: ['color', 'textcolor'], line: ['color'], box: ['border_color', 'bgcolor'],
  table: ['bgcolor', 'border_color'] })
function drawingKey(d) {
  const p = d.props || {}
  if (d.kind === 'table') {
    const cells = (d.cells || []).map((c) => `${c.row},${c.col}:${(c.props && c.props.text) || ''}`).sort().join('|')
    return `table|${p.position}|${cells}`
  }
  return `${d.kind}|${(GEOMETRY[d.kind] || []).map((k) => num(p[k])).join(',')}|${p.text || ''}`
}
const colourSame = (a, b) => (a == null && b == null) || (a != null && b != null && coloursAgree(normalizeColor(a), normalizeColor(b)))

/** The drawings agree: the same set, family by family (place, text, table cells), and the same colours where drawn. */
export function sameDrawings(engine, js) {
  const a = (engine || []).map((d) => ({ d, k: drawingKey(d) }))
  const b = (js || []).map((d) => ({ d, k: drawingKey(d) }))
  if (a.length !== b.length) return { same: false, why: `${a.length} drawings vs ${b.length}` }
  const pool = new Map()
  for (const x of b) pool.set(x.k, [...(pool.get(x.k) || []), x.d])
  for (const x of a) {
    const left = pool.get(x.k)
    if (!left || !left.length) return { same: false, why: `no drawing matches the engine's ${x.k.slice(0, 120)}` }
    const y = left.shift()
    for (const c of COLOURS[x.d.kind] || []) {
      if (!colourSame(x.d.props[c], y.props[c])) return { same: false, why: `${x.d.kind} ${c} ${x.d.props[c]} vs ${y.props[c]}` }
    }
    if (x.d.kind === 'table') {
      const cell = new Map((y.cells || []).map((c) => [`${c.row},${c.col}`, c.props || {}]))
      for (const c of x.d.cells || []) {
        const o = cell.get(`${c.row},${c.col}`) || {}
        for (const f of ['text_color', 'bgcolor']) {
          if (!colourSame((c.props || {})[f], o[f])) return { same: false, why: `table cell ${c.row},${c.col} ${f}` }
        }
      }
    }
  }
  return { same: true }
}

/** The values agree on every bar (both na, or both numbers within the harness tolerance). */
export function sameColumn(a, b, { marker = false } = {}) {
  if (!Array.isArray(a) && !(a instanceof Float64Array)) return { same: false, at: -1, why: 'no reference column' }
  if (!b || a.length !== b.length) return { same: false, at: -1, why: 'lengths differ' }
  const na = (v) => v === null || v === undefined || (typeof v === 'number' && !Number.isFinite(v))
  for (let i = 0; i < a.length; i++) {
    const x = a[i]
    const y = b[i]
    if (marker) {
      const mx = !na(x) && x !== 0
      const my = !na(y) && y !== 0
      if (mx !== my) return { same: false, at: i, why: `bar ${i}: drawn ${mx} vs ${my}` }
      continue
    }
    if (na(x) || na(y)) {
      if (na(x) && na(y)) continue
      return { same: false, at: i, why: `bar ${i}: ${na(x) ? 'na' : x} vs ${na(y) ? 'na' : y}` }
    }
    const d = Math.abs(x - y)
    if (!(d <= ABS_TOL || d <= REL_TOL * Math.abs(x))) return { same: false, at: i, why: `bar ${i}: ${x} vs ${y}` }
  }
  return { same: true }
}

/** The JavaScript lane's packed colour word (`prelude.js::__pack`: transparency in the top byte, red lowest) as
 *  `#rrggbbaa`, or null (no colour on this bar). */
export function unpackJsColour(v) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return null
  const r = v % 256
  const g = Math.floor(v / 256) % 256
  const b = Math.floor(v / 65536) % 256
  const tb = Math.floor(v / 16777216)
  const h = (x) => x.toString(16).padStart(2, '0')
  return `#${h(r)}${h(g)}${h(b)}${h(255 - tb)}`
}

const drawsNothing = (c) => { const n = normalizeColor(c); return n === null || n.endsWith('00') }

/** Two paints agree on every bar: both draw nothing, or both draw colours that agree (`compare.mjs::coloursAgree`,
 *  the harness's own rule: one unit of alpha quantisation, never a hue). */
export function sameColours(engine, js) {
  if (!Array.isArray(engine) || !js || engine.length !== js.length) return { same: false, at: -1, why: 'no reference colours' }
  for (let i = 0; i < engine.length; i++) {
    const a = engine[i]
    const b = unpackJsColour(js[i])
    if (drawsNothing(a) && drawsNothing(b)) continue
    if (drawsNothing(a) !== drawsNothing(b) || !coloursAgree(normalizeColor(a), b)) {
      return { same: false, at: i, why: `bar ${i}: ${normalizeColor(a) || 'none'} vs ${b || 'none'}` }
    }
  }
  return { same: true }
}

/** One output's series on one engine run: a value column, or a paint's colours. */
function engineSeries(e, line, paint) {
  if (paint) {
    const p = (e.paints || []).find((x) => x.line === line)
    return p && p.colours ? p.colours : undefined
  }
  const o = e.outputs.find((x) => x.line === line)
  return o ? e.columns[o.key] : undefined
}
const compareSeries = (ref, js, { marker, paint }) => (paint ? sameColours(ref, js) : sameColumn(ref, js, { marker }))
const sameRef = (a, b, { marker, paint }) => (paint
  ? (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => normalizeColor(x) === normalizeColor(b[i]))
    ? { same: true } : { same: false, why: 'its colours move with a refused statement' })
  : sameColumn(a, b, { marker }))

/** Run the JavaScript over a bar set. `{columns, meta, drawings}` or `{error: {code, message}}`. */
export function runJs(Q, source, bars, inputs = {}) {
  try {
    const list = bars.length > JS_MAX_BARS ? bars.slice(bars.length - JS_MAX_BARS) : bars
    const r = runScript(Q, source, { bars: list, inputs, data: {} }, { deadlineMs: 20000, ticks: 1e9 })
    return { columns: r.columns, meta: r.meta, drawings: r.drawings }
  } catch (e) {
    return { error: e instanceof ScriptLaneError ? { code: e.code, message: String(e.message).slice(0, 300) }
      : { code: 'script:runtime', message: String((e && e.message) || e).slice(0, 300) } }
  }
}

/** A bar set the JavaScript lane can read whole (it reads at most `JS_MAX_BARS`): the NEWEST bars, the same for both. */
export function capBars(set) {
  return set.bars.length > JS_MAX_BARS ? { ...set, bars: set.bars.slice(set.bars.length - JS_MAX_BARS) } : set
}

// ─── settings ────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The setting kinds the JavaScript lane offers a member (`authoring/jsScriptAnswer.js::INPUT_KINDS`). */
export const JS_SETTING_KINDS = Object.freeze({ int: 'int', float: 'float', bool: 'bool' })

/**
 * EVERY PINE INPUT IS A SETTING WITH THE SAME NAME, DEFAULT AND RANGE. `{ok, problems: [..], fixed: [..]}`: an input
 * of a kind the JavaScript lane has no setting for (a source, a colour, a choice of words, a timeframe) is held at its
 * Pine default and named in `fixed`; it must then NOT be declared as a JavaScript setting.
 */
export function settingsCheck(pineInputs, jsInputs) {
  const problems = []
  const fixed = []
  const js = isObj(jsInputs) ? jsInputs : {}
  const seen = new Set()
  for (const p of pineInputs) {
    const kind = JS_SETTING_KINDS[p.kind]
    const s = js[p.name]
    if (!kind) {
      fixed.push({ name: p.name, title: p.title, kind: p.kind, default: p.default ?? p.defaultText })
      if (s) problems.push(`${p.name}: a ${p.kind} input has no JavaScript setting kind; it is held at its default, not declared`)
      continue
    }
    seen.add(p.name)
    if (!s) { problems.push(`${p.name}: the Pine input "${p.title || p.name}" has no setting`); continue }
    const sk = JS_SETTING_KINDS[s.type] || (s.type === 'number' ? 'float' : s.type === 'boolean' ? 'bool' : null)
    if (sk !== kind && !(kind === 'float' && sk === 'int' && Number.isInteger(p.default))) {
      problems.push(`${p.name}: Pine ${p.kind}, setting ${s.type}`)
    }
    if (p.default === null || p.default === undefined) problems.push(`${p.name}: the Pine default is not a literal`)
    else if (s.default !== p.default) problems.push(`${p.name}: default ${JSON.stringify(s.default)} is not Pine's ${JSON.stringify(p.default)}`)
    if (p.title && s.label !== p.title) problems.push(`${p.name}: label ${JSON.stringify(s.label)} is not Pine's ${JSON.stringify(p.title)}`)
    if ((p.min ?? null) !== (typeof s.min === 'number' ? s.min : null)) problems.push(`${p.name}: min ${s.min} is not Pine's ${p.min}`)
    if ((p.max ?? null) !== (typeof s.max === 'number' ? s.max : null)) problems.push(`${p.name}: max ${s.max} is not Pine's ${p.max}`)
  }
  for (const k of Object.keys(js)) if (!seen.has(k)) problems.push(`${k}: a setting no Pine input declares`)
  return { ok: problems.length === 0, problems, fixed }
}

/** A changed value for one setting, inside its range, or null: an int +1 (or -1 at the top), a float x1.5, a bool flipped. */
export function variantOf(p) {
  if (p.kind === 'bool' && typeof p.default === 'boolean') return !p.default
  if ((p.kind !== 'int' && p.kind !== 'float') || typeof p.default !== 'number') return null
  if (Array.isArray(p.options) && p.options.length) {
    const other = p.options.find((o) => o !== p.default)
    return typeof other === 'number' ? other : null
  }
  let v = p.kind === 'int' ? p.default + 1 : (p.default === 0 ? 1 : p.default * 1.5)
  if (typeof p.max === 'number' && v > p.max) v = p.kind === 'int' ? p.default - 1 : (p.default + (p.min ?? p.default)) / 2
  if (typeof p.min === 'number' && v < p.min) return null
  if (typeof p.max === 'number' && v > p.max) return null
  return v === p.default ? null : v
}

const literal = (v) => (typeof v === 'boolean' ? String(v) : Number.isInteger(v) ? String(v) : String(v))

/** The source with ONE input's default replaced (its first positional argument, or `defval=`), or null. */
export function withInputDefault(source, p, value) {
  const rows = String(source).split(/\r?\n/)
  const row = rows[p.line - 1]
  if (row == null) return null
  const call = row.search(/\binput(?:\.\w+)?\s*\(/)
  if (call < 0) return null
  const open = row.indexOf('(', call)
  const rest = row.slice(open + 1)
  let next
  if (p.defaultArg === 'named') {
    next = rest.replace(/(\bdefval\s*=\s*)(-?\s*[\w.]+)/, (m, a) => `${a}${literal(value)}`)
  } else {
    next = rest.replace(/^(\s*)(-?\s*[\w.]+)/, (m, a) => `${a}${literal(value)}`)
  }
  if (next === rest) return null
  rows[p.line - 1] = row.slice(0, open + 1) + next
  return rows.join(LF)
}

// ─── the served program ──────────────────────────────────────────────────────────────────────────────────────────────
/**
 * THE PROGRAM A MEMBER IS SERVED: the translation, with every refused output taken out of its declaration and out of
 * every bar's result, every unproven per-bar colour folded to the output's declared colour, and (unless proven) every
 * drawing call doing nothing. A prefix that wraps `indicator()` before the program calls it; the program itself is
 * unchanged byte for byte below it.
 */
export function servedProgram(source, { refused = [], flatColour = [], drawings = false } = {}) {
  const cfg = JSON.stringify({ refused, flatColour, drawings: !!drawings })
  const prefix = [
    '// UCT: a translation of a Pine script, served only where it is proven equal. Refused by name: see its record.',
    `;(function () { var __c = ${cfg}; var __ind = indicator;`,
    '  indicator = function (d) {',
    '    var outs = {}; var keys = Object.keys(d.outputs || {});',
    '    for (var i = 0; i < keys.length; i++) {',
    '      var k = keys[i], o = d.outputs[k];',
    '      if (__c.refused.indexOf(k) >= 0) continue;',
    '      if (o && o.type === "fill" && Array.isArray(o.between) && (__c.refused.indexOf(o.between[0]) >= 0 || __c.refused.indexOf(o.between[1]) >= 0)) continue;',
    '      if (o && typeof o.text === "string" && __c.refused.indexOf(o.text) >= 0) continue;',
    '      if (o && __c.flatColour.indexOf(k) >= 0 && o.barColor === true) { var c = {}; for (var p in o) if (p !== "barColor") c[p] = o[p]; o = c; }',
    '      outs[k] = o;',
    '    }',
    '    var inner = d.compute; var kept = Object.keys(outs);',
    '    var noop = function () { return null; };',
    '    var nd = {}; for (var q in d) nd[q] = d[q]; nd.outputs = outs;',
    '    nd.compute = function (bar) {',
    '      var b = __c.drawings ? bar : new Proxy(bar, { get: function (t, p) { return (p === "label" || p === "box" || p === "line" || p === "table" || p === "remove") ? noop : t[p]; } });',
    '      var r = inner.call(this, b); if (!r || typeof r !== "object") return r;',
    '      var out = {}; for (var j = 0; j < kept.length; j++) { var v = r[kept[j]];',
    '        if (__c.flatColour.indexOf(kept[j]) >= 0 && v !== null && typeof v === "object") v = v.value;',
    '        if (v !== undefined) out[kept[j]] = v; }',
    '      return out;',
    '    };',
    '    return __ind(nd);',
    '  };',
    '})();',
  ].join(LF)
  return `${prefix}${LF}${source}`
}

// ─── the proof ───────────────────────────────────────────────────────────────────────────────────────────────────────
function mapOf(raw, jsMeta) {
  const out = {}
  for (const m of Array.isArray(raw) ? raw : []) {
    if (!isObj(m) || typeof m.key !== 'string' || !Number.isInteger(m.pine_line)) continue
    if (jsMeta && jsMeta.outputs && !jsMeta.outputs[m.key]) continue
    out[m.key] = m.pine_line
  }
  return out
}

/**
 * Prove a translation. `req`: `{pine, js, map: [{key, pine_line}], sets: [{name, bars, tf, symbol}], captures: [{id,
 * bars, plots: [{title, values}]}]}`. `Q`: the QuickJS module. Returns the record the server stores:
 * `{ok, served, outputs: {key: {proof, pineLine, title, sets}}, refused: [{key|pineLine, title, why}], settings,
 * drawings, servedSource, partial: {steps, spans, stuck}, ms}`.
 */
export function prove(Q, req) {
  const t0 = Date.now()
  try {
    return proveInner(Q, req, t0)
  } catch (err) {
    return { ok: false, served: false, why: `proof-threw: ${String((err && err.message) || err).slice(0, 200)}`,
      ms: Date.now() - t0 }
  }
}

function proveInner(Q, req, t0) {
  const pine = String(req.pine || '')
  const js = String(req.js || '')
  const sets = (Array.isArray(req.sets) ? req.sets : []).map(capBars)
  const trigger = engineServes(pine)
  if (trigger.serves) return { ok: false, served: false, why: 'engine-serves', engine: trigger, ms: Date.now() - t0 }
  const facts = outputsOf(pine)
  const ins = inputsOf(pine)
  // the program runs at all, on every set, at its defaults
  const base = sets.map((s) => runJs(Q, js, s.bars))
  const broken = base.find((r) => r.error)
  if (broken) return { ok: false, served: false, why: `js-${broken.error.code}`, detail: broken.error.message, ms: Date.now() - t0 }
  const meta = base[0] && base[0].meta
  const settings = settingsCheck(ins.inputs, meta && meta.inputs)
  const map = mapOf(req.map, meta)
  const pineByLine = new Map(facts.outputs.map((o) => [o.line, o]))
  const outputs = {}
  const refused = []
  const flatColour = []
  // ⛔ a translation whose settings are not Pine's settings is not served at all: a member would change a setting
  // that does not mean what the script's own settings mean
  if (!settings.ok) {
    return { ok: true, served: false, why: 'settings', settings, refused: [], outputs: {}, ms: Date.now() - t0 }
  }
  // THE PARTIAL RUN, peeled once on the original source
  const peel = peelToCompile(pine)
  if (peel.ok) peelRunRefusals(pine, peel, sets)
  const taint = peel.ok ? taintOf(pine, peel.spans) : { ok: false, tainted: new Set() }
  const programA = peel.ok ? applySpans(pine, peel.spans, '0.0') : null
  const programB = peel.ok ? applySpans(pine, peel.spans, SENTINEL_B) : null
  const engineA = programA ? sets.map((s) => engineColumns(programA, s)) : []
  const engineB = programB ? sets.map((s) => engineColumns(programB, s)) : []
  // the variants: one changed numeric or on/off setting at a time, both sides
  const variants = []
  for (const p of ins.inputs) {
    if (!JS_SETTING_KINDS[p.kind]) continue
    const v = variantOf(p)
    if (v === null) continue
    const src = withInputDefault(pine, p, v)
    if (!src) continue
    variants.push({ name: p.name, value: v, pine: src })
  }
  const fills = []
  // one partial run per changed setting, shared by every output (computed the first time an output asks)
  const variantRuns = new Map()
  const variantRun = (v) => {
    if (variantRuns.has(v.name)) return variantRuns.get(v.name)
    const vp = peelToCompile(v.pine)
    if (vp.ok) peelRunRefusals(v.pine, vp, sets)
    let out
    if (!vp.ok) out = { ok: false, stuck: vp.stuck }
    else {
      const seen = new Set()
      const union = [...peel.spans, ...vp.spans].filter((sp) => {
        const k = `${sp.start}:${sp.end}`
        if (seen.has(k)) return false
        seen.add(k)
        return true
      })
      const vt = taintOf(pine, union)
      const progA = applySpans(v.pine, union, '0.0')
      const progB = applySpans(v.pine, union, SENTINEL_B)
      out = { ok: vt.ok, stuck: vt.ok ? null : 'unreadable', tainted: vt.tainted,
        a: sets.map((st) => engineColumns(progA, st)), b: sets.map((st) => engineColumns(progB, st)),
        js: sets.map((st) => runJs(Q, js, st.bars, { [v.name]: v.value })) }
    }
    variantRuns.set(v.name, out)
    return out
  }
  const metaOut = (meta && meta.outputs) || {}
  for (const [key, om] of Object.entries(metaOut)) {
    const type = om.type
    const line = map[key]
    const pout = Number.isInteger(line) ? pineByLine.get(line) : null
    const title = (pout && pout.title) || om.label || key
    const rec = { key, pineLine: line ?? null, pineKind: pout ? pout.kind : null, title, type }
    if (!pout) { refused.push({ ...rec, why: 'it is not mapped to an output of the Pine script' }); continue }
    if (type === 'hline') {
      const lv = (engineA.find((e) => e.levels) || {}).levels || []
      const pineInput = pout.hlineName ? ins.inputs.find((i) => i.name === pout.hlineName) : null
      const pinePrice = pout.hlinePrice ?? (pineInput ? pineInput.default : (lv.find((l) => l.line === line) || {}).value)
      const jsPrice = typeof om.price === 'number' ? om.price
        : (meta.inputs && meta.inputs[om.price] ? meta.inputs[om.price].default : null)
      // a level at a setting must stand at THAT setting on both sides (the settings check already holds its default)
      const sameSetting = !pineInput || om.price === pineInput.name
      if (sameSetting && typeof pinePrice === 'number' && typeof jsPrice === 'number' && Math.abs(pinePrice - jsPrice) <= ABS_TOL) {
        outputs[key] = { ...rec, proof: PROOF_STATIC }
      } else refused.push({ ...rec, why: `its level ${jsPrice} is not the Pine level ${pinePrice}` })
      continue
    }
    const marker = type === 'marker'
    const paint = type === 'background' || type === 'barcolor'
    if (paint ? pout.kind !== (type === 'background' ? 'bgcolor' : 'barcolor') : false) {
      refused.push({ ...rec, why: `a ${type} is not how this check compares a Pine ${pout.kind}` }); continue
    }
    if (type === 'fill' && pout.kind === 'fill') { fills.push({ key, om, pout, rec }); continue }   // after its edges
    if (!(DRAWN_VALUE.has(type) || marker || paint)) {
      refused.push({ ...rec, why: `a ${type} has no comparison yet` }); continue
    }
    if (!paint && !(marker ? PINE_MARK.has(pout.kind) : PINE_VALUE.has(pout.kind))) {
      refused.push({ ...rec, why: `a ${type} is not how this check compares a Pine ${pout.kind}` }); continue
    }
    const proofs = []
    let failWhy = null
    // (a) THE ENGINE
    let engineWhy = null
    if (!peel.ok) engineWhy = `the engine's partial run did not compile (${peel.stuck})`
    else if (!taint.ok) engineWhy = 'the source could not be read for what the peel changed'
    else if ((paint ? pout.allNames : pout.valueNames).some((n) => taint.tainted.has(n))) engineWhy = 'it reads a statement the engine refused'
    else {
      const per = []
      for (let s = 0; s < sets.length && !engineWhy; s++) {
        const ea = engineA[s]
        const eb = engineB[s]
        if (ea.skip || eb.skip) { engineWhy = `the engine's partial run on ${sets[s].name}: ${ea.skip || eb.skip}`; break }
        const ra = engineSeries(ea, line, paint)
        const rb = engineSeries(eb, line, paint)
        if (!ra || !rb) { engineWhy = 'the engine\'s partial run does not compute it'; break }
        const indep = sameRef(ra, rb, { marker, paint })
        if (!indep.same) { engineWhy = `it moves with a refused statement (${indep.why})`; break }
        const eq = compareSeries(ra, base[s].columns[key], { marker, paint })
        if (!eq.same) { engineWhy = `it differs from the engine on ${sets[s].name}, ${eq.why}`; rec.mismatch = true; failWhy = failWhy || engineWhy; break }
        per.push(sets[s].name)
      }
      // every changed setting, both sides. The variant is peeled on its own (a setting can change what the engine
      // folds, so what it refuses); the spans applied are the UNION of both peels, and the taint is asked again of
      // exactly those spans, with the second number's run beside it, as at the defaults
      for (const v of variants) {
        if (engineWhy) break
        const vr = variantRun(v)
        if (!vr.ok) { engineWhy = `with ${v.name} = ${v.value} the engine's partial run did not compile (${vr.stuck})`; break }
        if ((paint ? pout.allNames : pout.valueNames).some((n) => vr.tainted.has(n))) {
          engineWhy = `with ${v.name} = ${v.value} it reads a statement the engine refused`; break
        }
        for (let s = 0; s < sets.length; s++) {
          const ev = vr.a[s]
          const evb = vr.b[s]
          const jv = vr.js[s]
          if (ev.skip || evb.skip || jv.error) { engineWhy = `with ${v.name} = ${v.value}: ${ev.skip || evb.skip || jv.error.code}`; break }
          const rv = engineSeries(ev, line, paint)
          const rvb = engineSeries(evb, line, paint)
          if (!rv || !rvb) { engineWhy = `with ${v.name} = ${v.value} the engine's partial run does not compute it`; break }
          const indep = sameRef(rv, rvb, { marker, paint })
          if (!indep.same) { engineWhy = `with ${v.name} = ${v.value} it moves with a refused statement`; break }
          const eq = compareSeries(rv, jv.columns[key], { marker, paint })
          if (!eq.same) { engineWhy = `with ${v.name} = ${v.value} it differs on ${sets[s].name}, ${eq.why}`; rec.mismatch = true; failWhy = failWhy || engineWhy; break }
        }
      }
      if (!engineWhy && per.length === sets.length && sets.length) {
        proofs.push({ proof: PROOF_ENGINE, sets: per, settings: variants.map((v) => `${v.name}=${v.value}`) })
      }
    }
    // (b) TRADINGVIEW
    let tvWhy = null
    for (const cap of paint ? [] : (Array.isArray(req.captures) ? req.captures : [])) {   // a capture's paints: not read yet
      const plot = (cap.plots || []).filter((p) => p.title && p.title === pout.title)
      // a capture longer than the JavaScript lane reads, or a title it holds twice, is no evidence either way
      if (plot.length !== 1 || !Array.isArray(cap.bars) || cap.bars.length > JS_MAX_BARS) continue
      const run = runJs(Q, js, cap.bars)
      if (run.error) { tvWhy = `on capture ${cap.id}: ${run.error.code}`; continue }
      const n = Math.min(plot[0].values.length, run.columns[key] ? run.columns[key].length : 0)
      const tvCol = plot[0].values.slice(plot[0].values.length - n)
      const jsCol = Array.from(run.columns[key] || []).slice(-n)
      const eq = n > 0 && n === cap.bars.length ? sameColumn(tvCol, jsCol, { marker }) : { same: false, why: 'bars differ' }
      if (eq.same) proofs.push({ proof: PROOF_TRADINGVIEW, capture: cap.id, bars: n })
      else { tvWhy = `it differs from TradingView on ${cap.id}, ${eq.why}`; rec.mismatch = true; failWhy = failWhy || tvWhy }
    }
    // ⛔ ONE PROOF THAT FAILED REFUSES IT, whatever else passed: a mismatch anywhere is a translation that is wrong
    if (rec.mismatch) { refused.push({ ...rec, why: failWhy }); continue }
    if (!proofs.length) { refused.push({ ...rec, why: engineWhy || tvWhy || 'no reference computes it' }); continue }
    outputs[key] = { ...rec, proof: proofs[0].proof, proofs }
    if (om.barColor === true) flatColour.push(key)
  }
  // FILLS, after their edges: a fill of ONE colour between two outputs that are themselves served is served when its
  // colour is the Pine fill's (the engine's own reading of it, `presentation.fills`, k-th fill call = k-th entry) and it
  // is drawn on exactly the bars both edges have a value. A fill whose colour changes bar by bar has no comparison yet.
  const pineFills = facts.outputs.filter((o) => o.kind === 'fill')
  const engFills = ((engineA.find((e) => e && e.fills) || {}).fills) || null
  for (const { key, om, pout, rec } of fills) {
    const k = pineFills.indexOf(pout)
    const ef = engFills && engFills.length === pineFills.length ? engFills[k] : null
    const edgeLines = pout.edgeNames.map((n) => (facts.outputs.find((o) => o.assigned.includes(n)) || {}).line)
    const between = Array.isArray(om.between) ? om.between : []
    const jsLines = between.map((b) => map[b])
    let why = null
    if (!ef) why = 'the engine does not read this fill'
    else if (ef.colorCondition || typeof ef.color !== 'string') why = 'a fill whose colour changes bar by bar has no comparison yet'
    else if (pout.allNames.some((n) => taint.tainted.has(n))) why = 'it reads a statement the engine refused'
    else if (between.length !== 2 || !between.every((b) => outputs[b])) why = 'its edges are not both served'
    else if (JSON.stringify([...jsLines].sort()) !== JSON.stringify([...edgeLines].sort())) why = 'its edges are not the Pine fill\'s edges'
    else {
      const want = normalizeColor(ef.color)
      const alpha = Math.round(255 * (typeof ef.opacity === 'number' ? ef.opacity : 1))
      const colour = want ? `${want.slice(0, 7)}${alpha.toString(16).padStart(2, '0')}` : null
      for (let s = 0; s < sets.length && !why; s++) {
        const c = base[s].columns[`${key}__color`]
        const ea = base[s].columns[between[0]]
        const eb = base[s].columns[between[1]]
        for (let i = 0; c && i < c.length; i++) {
          const has = Number.isFinite(ea[i]) && Number.isFinite(eb[i])
          const got = unpackJsColour(Number.isNaN(c[i]) ? null : c[i])
          if (!has) continue
          if (!got || !coloursAgree(got, colour)) { why = `its colour on ${sets[s].name}, bar ${i}: ${got || 'none'} vs ${colour}`; rec.mismatch = true; break }
        }
        if (!c) why = 'it computed no colour'
      }
    }
    if (why) refused.push({ ...rec, why })
    else outputs[key] = { ...rec, proof: PROOF_STATIC, edges: between }
  }
  // THE DRAWINGS, as one set: proven against the engine on every set and every changed setting, or none is drawn
  const drawingsMade = base.some((r) => (r.drawings || []).length)
  let drawingsProof = null
  let drawingsWhy = null
  const ds = drawingStatementsOf(pine)
  const pineDraws = ds.lines.length > 0
  if (drawingsMade || pineDraws) {
    if (!peel.ok) drawingsWhy = `the engine's partial run did not compile (${peel.stuck})`
    else if (!ds.ok || !taint.ok) drawingsWhy = 'the source could not be read for what the peel changed'
    else if (ds.lines.some((l) => peel.spans.some((sp) => l >= sp.start && l <= sp.end))) drawingsWhy = 'a drawing statement is one the engine refused'
    else if (ds.names.some((n) => taint.tainted.has(n))) drawingsWhy = 'a drawing reads a statement the engine refused'
    else {
      for (let s = 0; s < sets.length && !drawingsWhy; s++) {
        const ea = engineA[s].drawings
        const eb = engineB[s].drawings
        if (!ea || !eb || ea.why || eb.why) { drawingsWhy = (ea && ea.why) || (eb && eb.why) || 'not computed'; break }
        if (!sameDrawings(ea.live, eb.live).same) { drawingsWhy = 'they move with a refused statement'; break }
        const eq = sameDrawings(ea.live, base[s].drawings)
        if (!eq.same) { drawingsWhy = `they differ from the engine's on ${sets[s].name}: ${eq.why}`; break }
      }
      for (const v of variants) {
        if (drawingsWhy) break
        const vr = variantRun(v)
        if (!vr.ok || ds.names.some((n) => vr.tainted.has(n))) { drawingsWhy = `with ${v.name} = ${v.value} the engine refuses them`; break }
        for (let s = 0; s < sets.length; s++) {
          const ea = vr.a[s].drawings
          const eb = vr.b[s].drawings
          if (!ea || !eb || ea.why || eb.why || vr.js[s].error) { drawingsWhy = `with ${v.name} = ${v.value}: ${(ea && ea.why) || 'not computed'}`; break }
          if (!sameDrawings(ea.live, eb.live).same) { drawingsWhy = `with ${v.name} = ${v.value} they move with a refused statement`; break }
          const eq = sameDrawings(ea.live, vr.js[s].drawings)
          if (!eq.same) { drawingsWhy = `with ${v.name} = ${v.value} they differ on ${sets[s].name}: ${eq.why}`; break }
        }
      }
      if (!drawingsWhy) drawingsProof = { proof: PROOF_ENGINE, sets: sets.map((st) => st.name), settings: variants.map((v) => `${v.name}=${v.value}`) }
    }
  }
  // the Pine outputs nobody translated, named
  const mapped = new Set(Object.values(map))
  const untranslated = facts.outputs.filter((o) => !mapped.has(o.line))
    .map((o) => ({ pineLine: o.line, pineKind: o.kind, title: o.title, why: 'the translation has no output for it' }))
  const keys = Object.keys(outputs)
  const refusedKeys = refused.map((r) => r.key).filter(Boolean)
  const served = keys.length > 0 || !!(drawingsProof && drawingsMade)
  let servedSource = null
  if (served) {
    servedSource = servedProgram(js, { refused: refusedKeys, flatColour, drawings: !!drawingsProof })
    // ⛔ THE SERVED PROGRAM IS RUN AGAIN: its columns must be the proven ones, value for value, and nothing else drawn
    for (let s = 0; s < sets.length; s++) {
      const r = runJs(Q, servedSource, sets[s].bars)
      if (r.error) return { ok: false, served: false, why: `served-${r.error.code}`, ms: Date.now() - t0 }
      if (Object.keys(r.meta.outputs).sort().join() !== keys.slice().sort().join()) {
        return { ok: false, served: false, why: 'served-outputs-differ', ms: Date.now() - t0 }
      }
      const drawn = drawingsProof ? sameDrawings(base[s].drawings, r.drawings) : { same: !(r.drawings || []).length }
      if (!drawn.same) return { ok: false, served: false, why: 'served-drawings-differ', ms: Date.now() - t0 }
      for (const k of keys) {
        if (outputs[k].type === 'hline') continue                      // a level has no column, only its price
        const eq = sameColumn(base[s].columns[k], r.columns[k])
        if (!eq.same) return { ok: false, served: false, why: `served-column-${k}`, ms: Date.now() - t0 }
      }
    }
  }
  return {
    ok: true, served, outputs, refused: [...refused, ...untranslated], settings,
    flatColour,
    drawings: drawingsProof ? null : (drawingsMade || pineDraws) ? `refused: ${drawingsWhy || 'the translation draws none of them'}` : null,
    drawingsProof,
    servedSource,
    partial: { compiled: peel.ok, steps: peel.steps, spans: peel.spans.length, stuck: peel.stuck,
      tainted: [...taint.tainted].slice(0, 50) },
    variants: variants.map((v) => ({ name: v.name, value: v.value })),
    ms: Date.now() - t0,
  }
}
