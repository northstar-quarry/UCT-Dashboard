// app/src/components/chart/engine/jsLane/scriptReads.js
//
// ⭐⭐ (2026-11-30, gap #1) WHAT A JAVASCRIPT INDICATOR READS BEYOND ITS OWN BARS: other symbols and higher timeframes.
// A script DECLARES them up front (`indicator({ symbols: ['SPY'], timeframes: ['W'], ... })`), the stored document
// carries the declaration (`compute.symbols`, `compute.timeframes`: `jsScriptAnswer.definitionFromScript` copies the
// sandbox's own reading of it), so the chart knows the supply before any run: what to fetch
// (`otherSymbols.js::symTickersOf` lists a script's declared symbols, so the formula lane's fetch plan asks for them)
// and what to refuse.
//
// ⛔⛔ EVERY VALUE IS THE FORMULA LANE'S, NEVER THIS LANE'S OWN. One read (a symbol, a timeframe, or a symbol at a
// timeframe; one bar field) is an ordinary formula tree, `sym('SPY', close)`, `tf(close, 'W')`,
// `sym('XLK', tf(close, 'W'))`, computed by `computeFor` (the browser) or `alert_user_series._make_value_fn` (the
// server) on the chart's own bars: the alignment by session, the LAST CLOSED period of a higher timeframe (no
// look-ahead, no repaint), never forward-filled across a missing bar, and every refusal by its own name.
// ⛔ A leaf (the bounds file and the shared guard only): `otherSymbols.js` imports it.
import CROSS from '../../builder/authoring/crossContext.json'
import { crossSymbolCode, fanOutSentence, OTHER_SYMBOL_FAN_OUT, OTHER_SYMBOL_UNSERVABLE, OTHER_SYMBOL_AMBIGUOUS } from '../crossSymbolCode.js'

/** The higher timeframes a script may declare (`crossContext.json::scriptTimeframes`). */
export const SCRIPT_TIMEFRAMES = Object.freeze([...CROSS.scriptTimeframes])
/** The bar fields one read supplies (`crossContext.json::scriptReadFields`); hl2 / hlc3 / ohlc4 are derived in the sandbox. */
export const SCRIPT_READ_FIELDS = Object.freeze([...CROSS.scriptReadFields])
/** A declared timeframe outside `SCRIPT_TIMEFRAMES`. */
export const SCRIPT_TIMEFRAME_GUARD = 'script:timeframe'
/** The source's own declaration names a symbol or timeframe the stored document does not supply. */
export const SCRIPT_READS_UNDECLARED_GUARD = 'script:reads-undeclared'

const isScriptDoc = (def) => !!(def && def.compute && def.compute.kind === 'script')
const norm = (v) => String(v).trim().toUpperCase()
const listOf = (v) => (Array.isArray(v) ? [...new Set(v.filter((x) => typeof x === 'string' && x.trim()).map(norm))] : [])

/** `{symbols, timeframes}` a script document declares (upper-cased, without repeats); empty for any other document. */
export function scriptReadsOf(def) {
  if (!isScriptDoc(def)) return { symbols: [], timeframes: [] }
  return { symbols: listOf(def.compute.symbols), timeframes: listOf(def.compute.timeframes) }
}

const _atMemo = new WeakMap()
/**
 * ⭐⭐ (2026-12-12, plan S1) THE DOCUMENT AS ONE INSTANCE'S SETTINGS MAKE IT: a symbol or timeframe setting
 * (`inputs[].scriptRead`, `jsLane/inputSchema.js`) is a read like a declared one, so the member's choice joins
 * `compute.symbols` / `compute.timeframes` and is fetched, decided and supplied by the same rules before the run (the
 * prelude reads the same values from `IN.inputs`). The document itself when nothing is added; memoised per document and
 * choice, so a chart recomputing at the same settings gets the same object.
 */
export function scriptDocumentAt(def, inputs) {
  if (!isScriptDoc(def) || !Array.isArray(def.inputs)) return def
  const have = scriptReadsOf(def)
  const add = { symbol: [], timeframe: [] }
  for (const spec of def.inputs) {
    if (!spec || (spec.scriptRead !== 'symbol' && spec.scriptRead !== 'timeframe')) continue
    const v = inputs && Object.prototype.hasOwnProperty.call(inputs, spec.key) ? inputs[spec.key] : spec.default
    if (typeof v !== 'string' || !v.trim()) continue
    const n = norm(v)
    const list = spec.scriptRead === 'symbol' ? have.symbols : have.timeframes
    if (!list.includes(n) && !add[spec.scriptRead].includes(n)) add[spec.scriptRead].push(n)
  }
  if (!add.symbol.length && !add.timeframe.length) return def
  const key = `${add.symbol.join(',')}|${add.timeframe.join(',')}`
  let byDef = _atMemo.get(def)
  if (!byDef) { byDef = new Map(); _atMemo.set(def, byDef) }
  if (!byDef.has(key)) {
    byDef.set(key, { ...def, compute: { ...def.compute, symbols: [...have.symbols, ...add.symbol],
      timeframes: [...have.timeframes, ...add.timeframe] } })
  }
  return byDef.get(key)
}

/** Does this script read anything beyond its own bars? */
export function scriptHasReads(def) {
  const r = scriptReadsOf(def)
  return r.symbols.length > 0 || r.timeframes.length > 0
}

/** Why a script's declaration cannot be supplied at all, `{guard, message}`, or null. Decided from the declaration
 *  alone, before anything is fetched: the shared other-symbol guard (`crossSymbolCode`: a spelling the store cannot
 *  hold, one that also names an index, more than the fetch budget) and the timeframes. */
export function scriptReadRefusal(def) {
  const { symbols, timeframes } = scriptReadsOf(def)
  const code = crossSymbolCode(symbols)
  if (code === OTHER_SYMBOL_FAN_OUT) return { guard: code, message: fanOutSentence(symbols) }
  if (code === OTHER_SYMBOL_UNSERVABLE) {
    const bad = symbols.filter((t) => !new RegExp(CROSS.tickerPattern).test(t))
    return { guard: code, message: `This indicator declares ${bad.join(', ')}, a spelling the bar store cannot hold `
      + '(a US ticker of 1 to 5 letters, or a class share such as BRK.B), so it is not computed' }
  }
  if (code === OTHER_SYMBOL_AMBIGUOUS) {
    const bad = symbols.filter((t) => CROSS.ambiguousBare.includes(t))
    return { guard: code, message: `This indicator declares ${bad.join(', ')}, letters that also name a market index or `
      + 'commodity outside the bar store, so which instrument it means cannot be settled; it is not computed' }
  }
  const badTf = timeframes.filter((t) => !SCRIPT_TIMEFRAMES.includes(t))
  if (badTf.length) {
    return { guard: SCRIPT_TIMEFRAME_GUARD, message: `This indicator declares the timeframe ${badTf.join(', ')}; a `
      + `JavaScript indicator reads ${SCRIPT_TIMEFRAMES.join(' or ')} (the last closed period), so it is not computed` }
  }
  return null
}

/** The symbols the chart fetches for a script (none when its declaration is refused: nothing is fetched for it). */
export function scriptFetchSymbols(def) {
  if (!isScriptDoc(def) || scriptReadRefusal(def)) return []
  return scriptReadsOf(def).symbols
}

/** The key one read is supplied under: `<SYMBOL>|<TF>|<field>`, '' for the chart's own symbol / timeframe. */
export const readKey = (sym, tf, field) => `${sym || ''}|${tf || ''}|${field}`

/** Every read a declaration supplies: each symbol at the chart's timeframe and at each declared timeframe, and the
 *  chart's own symbol at each declared timeframe; each with every field. `[{key, sym, tf, field}]`. */
export function scriptReadPlan(def) {
  const { symbols, timeframes } = scriptReadsOf(def)
  const out = []
  const add = (sym, tf) => { for (const field of SCRIPT_READ_FIELDS) out.push({ key: readKey(sym, tf, field), sym, tf, field }) }
  for (const sym of symbols) { add(sym, ''); for (const tf of timeframes) add(sym, tf) }
  for (const tf of timeframes) add('', tf)
  return out
}

/** The daily code: on a chart below a day, the LAST FINISHED day (U-DAILY, `dailyReadSupply.js`). */
export const SCRIPT_DAILY_READ = 'D'

/** The formula tree of one read: `sym('SPY', close)`, `tf(close, 'W')`, `sym('XLK', tf(close, 'W'))` (the formula
 *  lane's own placement: `sym` outside `tf`). ⭐⭐ (2026-12-01) A DAILY read is the one exception, again the formula
 *  lane's own: a daily read sits at the chart's level and holds the other symbol (`tf(sym('SPY', close), 'D')`,
 *  `interpret.js::assertSymPlacement`), so the daily-read supply hands it that symbol's daily bars. */
export function readTree(sym, tf, field) {
  let node = { type: 'series', name: field }
  if (tf === SCRIPT_DAILY_READ) {
    if (sym) node = { type: 'sym', value: sym, args: [node] }
    return { type: 'tf', value: tf, args: [node] }
  }
  if (tf) node = { type: 'tf', value: tf, args: [node] }
  if (sym) node = { type: 'sym', value: sym, args: [node] }
  return node
}

/** ⭐⭐ (2026-12-01) Every read tree a script document's declaration supplies (one per symbol and timeframe, the close
 *  standing for every field: the trees differ only in their leaf), so a question asked of a formula's trees (which daily
 *  bars it needs, `dailyReadSupply.js`) is asked of the script's reads the same way. `[]` for any other document. */
export function scriptReadTrees(def) {
  if (!isScriptDoc(def) || scriptReadRefusal(def)) return []
  const seen = new Set()
  const out = []
  for (const r of scriptReadPlan(def)) {
    const k = `${r.sym}|${r.tf}`
    if (seen.has(k)) continue
    seen.add(k)
    out.push(readTree(r.sym, r.tf, 'close'))
  }
  return out
}

/** The read as an ordinary one-plot formula document (`v`), the shape `scriptColumns.js` hands `computeFor`. */
export function readDefinition(def, sym, tf, field) {
  const key = readKey(sym, tf, field)
  return { schemaVersion: 1, id: `__script-read:${def && def.id}:${key}`, version: 1,
    compute: { kind: 'ast', fn: `script-read:${key}`, rev: 1, ast: readTree(sym, tf, field) },
    meta: { name: key }, placement: { target: 'pane', pane: { height: 0.15 } }, inputs: [],
    plots: [{ key: 'v', label: key, style: 'line', role: 'primary' }] }
}
