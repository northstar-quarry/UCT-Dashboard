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
import { withColumnErrors, columnErrors } from './astColumns.js'
import { notifyColumnsLanded } from './serverCompute.js'
import { scriptHasReads, scriptReadsOf, scriptReadRefusal, readDefinition } from './jsLane/scriptReads.js'
import { resolveFormulaSymbols, otherSymbolPending, otherSymbolsSignature } from './otherSymbols.js'
import { scriptColumnKeysOf, scriptObjectsPayload } from './jsLane/scriptDrawings.js'
import { withRuntimeObjects } from './runtime/runtimeObjects.js'

export const SCRIPT_COMPUTING_SENTENCE = 'UCT is running this script on this chart; it is drawn when that finishes'
export const SCRIPT_SANDBOX_FAILED_GUARD = 'script:sandbox-unavailable'
const MEMO_MAX = 64
const memo = new Map()          // key -> {state: 'pending'|'done', columns?, error?}
let _sandbox = null             // the loaded QuickJS module, once it is
// ⛔ THE SANDBOX IS INSTALLED, NEVER IMPORTED (2026-11-29): this module is in the registry's graph, which a worker built as
// one file also imports, and the sandbox's own `import()` cannot be split there. The main thread installs it
// (`jsLane/install.js`); in a host that never did, a script document is refused by name.
let _install = null             // {load} -> a promise of {Q, run, ScriptLaneError}
export function installScriptSandbox(install) { _install = install && typeof install.load === 'function' ? install : null }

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
    let h = 0
    for (let i = 0; i < col.length; i++) { const v = col[i]; h = (Math.imul(h, 31) + (Number.isFinite(v) ? Math.round(v * 1e6) : -1)) | 0 }
    s += `${k}:${h};`
  }
  return s
}

/** The script document's declared data reads as columns on these bars, through the formula lane (`computeFor`). */
function dataColumns(def, bars, ctx, computeFor) {
  const ids = Array.isArray(def.compute.data) ? def.compute.data.filter((x) => typeof x === 'string') : []
  if (!ids.length) return {}
  const out = {}
  for (const id of ids) {
    // one ordinary formula document per read, in the shape the member path builds (`applyPatch`): its vouch and masks
    const tree = { type: 'sym', value: id, args: [{ type: 'series', name: 'close' }] }
    const synth = { schemaVersion: 1, id: `__script-data:${def.id}:${id}`, version: 1,
      compute: { kind: 'ast', fn: `script-data:${id}`, rev: 1, ast: tree },
      meta: { name: id, formulaDataReads: [id] }, placement: { target: 'pane', pane: { height: 0.15 } }, inputs: [],
      plots: [{ key: 'v', label: id, style: 'line', role: 'primary' }] }
    const cols = computeFor(synth, bars, {}, { ...(ctx || {}), hostPane: undefined }) || {}
    const c = cols.v
    out[id] = c ? Array.from(c, (v) => (Number.isFinite(v) ? v : null)) : bars.map(() => null)
  }
  return out
}

/**
 * ⭐⭐ (2026-11-30, gap #1) The other symbols and higher timeframes a script declared, as the run is handed them:
 * `{sig: ''}` (it declares none), `{refused: {guard, message}}`, `{pending: true}` (a symbol's bars are not in hand
 * yet), or `{sig, supply: {symbols, timeframes, read}}` where `read(key)` computes ONE read through the formula lane.
 */
export function readSupply(def, bars, ctx, computeFor) {
  if (!scriptHasReads(def)) return { sig: '' }
  const whole = scriptReadRefusal(def)
  if (whole) return { refused: whole }
  const { symbols, timeframes } = scriptReadsOf(def)
  const secondary = ctx && ctx.secondary
  if (symbols.length) {
    const decision = resolveFormulaSymbols(def, { secondary, framed: !!(ctx && ctx.framed) })
    const settled = decision.refused.find((r) => !otherSymbolPending(r))
    if (settled) {
      const reason = String(settled.reason || '')
      return { refused: { guard: settled.code,
        message: /^This indicator/.test(reason) ? reason : `This indicator reads \`${settled.ticker}\`: ${reason}` } }
    }
    if (decision.refused.length) return { pending: true }
  }
  const sig = `${otherSymbolsSignature(def, secondary, ctx && ctx.tf)}|tf:${(ctx && ctx.tf) || ''}|ext:${ctx && ctx.extended === true ? 1 : 0}`
  const read = (key) => {
    const [sym, tf, field] = String(key).split('|')
    const cols = computeFor(readDefinition(def, sym, tf, field), bars, {}, { ...(ctx || {}), hostPane: undefined }) || {}
    const err = columnErrors(cols).v
    if (err) return { guard: err.guard || 'script:runtime', message: err.message || `the read ${key} could not be computed` }
    const c = cols.v
    if (!c || c.length !== bars.length) return { guard: 'script:runtime', message: `the read ${key} could not be computed on this chart` }
    return { v: Array.from(c, (v) => (Number.isFinite(v) ? v : null)) }
  }
  return { sig, supply: { symbols, timeframes, read } }
}

function errorColumns(def, code, message) {
  const errs = {}
  for (const k of scriptColumnKeysOf(def)) errs[k] = { guard: code, message }
  return withColumnErrors({}, errs)
}

/**
 * The columns of a script document on these bars: the memoised run, `{}` while it computes, or every output refused
 * by name. `computeFor` is the registry's (passed in: this module must not import the registry it serves).
 */
export function scriptColumnsFor(def, bars, inputs, ctx, computeFor) {
  const source = def && def.compute && typeof def.compute.source === 'string' ? def.compute.source : ''
  const list = Array.isArray(bars) ? bars : []
  const data = dataColumns(def, list, ctx, computeFor)
  // ⭐⭐ (2026-11-30, gap #1) its declared reads: refused or still loading decide the answer before any run
  const reads = readSupply(def, list, ctx, computeFor)
  if (reads.refused) return errorColumns(def, reads.refused.guard, reads.refused.message)
  if (reads.pending) return {}
  // (whether the newest bar is forming joins the key: a drawing written on it is marked by it, gap #2)
  const forming = ctx && typeof ctx.newestBarIsForming === 'boolean' ? ctx.newestBarIsForming : null
  const key = `${def.id}|${hashText(source)}|${barsKey(list)}|${JSON.stringify(inputs || {})}|${columnKey(data)}|${reads.sig}|f:${forming}`
  const hit = memo.get(key)
  if (hit && hit.state === 'done') return hit.error ? errorColumns(def, hit.error.code, hit.error.message) : hit.columns
  if (hit) return {}
  const entry = { state: 'pending' }
  memo.set(key, entry)
  if (memo.size > MEMO_MAX) memo.delete(memo.keys().next().value)
  if (!_install) {
    entry.state = 'done'
    entry.error = { code: SCRIPT_SANDBOX_FAILED_GUARD, message: 'a JavaScript indicator is drawn on the chart, and this view does not run one' }
    return errorColumns(def, entry.error.code, entry.error.message)
  }
  const finish = (S) => {
    try {
      const r = S.run(S.Q, source, { bars: list, inputs: inputs || {}, data, ...(reads.supply ? { reads: reads.supply } : {}) })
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
      // ⭐⭐ (gap #2) its drawings ride the record as a run's do (`runtime/runtimeObjects.js`): the binder draws them
      const drawn = scriptObjectsPayload(r.drawings, { barCount: list.length, forming })
      if (drawn) withRuntimeObjects(entry.columns, drawn)
    } catch (e) {
      entry.error = e instanceof S.ScriptLaneError ? { code: e.code, message: e.message }
        : { code: 'script:runtime', message: String((e && e.message) || e) }
    }
    entry.state = 'done'
  }
  if (_sandbox) {
    finish(_sandbox)                     // loaded: the run is synchronous and bounded by its deadline
    return entry.error ? errorColumns(def, entry.error.code, entry.error.message) : entry.columns
  }
  _install.load().then((S) => { _sandbox = S; finish(S); notifyColumnsLanded() }).catch((e) => {
    entry.error = { code: SCRIPT_SANDBOX_FAILED_GUARD, message: `the script sandbox could not load (${(e && e.message) || e})` }
    entry.state = 'done'
    notifyColumnsLanded()
  })
  return {}
}

/** Is this script document still computing for these columns? `{what, sentence}`, or null. */
export function scriptRunPendingOf(def, cols) {
  if (!def || !def.compute || def.compute.kind !== 'script' || !cols) return null
  if (Object.keys(cols).length !== 0) return null
  return { what: 'values', sentence: SCRIPT_COMPUTING_SENTENCE }
}

/** For tests: forget every memoised run (the loaded sandbox is kept). */
export function resetScriptColumns() { memo.clear() }
/** For tests and the warm path: load the sandbox now, so the next ask runs synchronously. */
export async function warmScriptLane() {
  if (!_install) throw new Error('the script sandbox is not installed (jsLane/install.js)')
  _sandbox = await _install.load()
  return _sandbox
}
