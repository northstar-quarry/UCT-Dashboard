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
import { checkData, indexSentence, breadthReadSentence } from '../dataRegistry.js'
import { portReadsOf, uctReadOf } from './deepvueReads.js'
import { SCRIPT_READ_BUDGET } from './scriptReadBudget.js'
import { crossSymbolCode, fanOutSentence, OTHER_SYMBOL_FAN_OUT, OTHER_SYMBOL_UNSERVABLE, OTHER_SYMBOL_AMBIGUOUS } from '../crossSymbolCode.js'

/** The higher timeframes a script may declare (`crossContext.json::scriptTimeframes`). */
export const SCRIPT_TIMEFRAMES = Object.freeze([...CROSS.scriptTimeframes])
/** ⭐⭐ (2026-12-31) the minute timeframes read INSIDE each bar (`bar.intrabars('5', ...)`, `scriptIntrabars.js`), which may be declared too. */
export const SCRIPT_INTRABAR_MINUTES = Object.freeze([...CROSS.scriptIntrabarMinutes])
/** The bar fields one read supplies (`crossContext.json::scriptReadFields`); hl2 / hlc3 / ohlc4 are derived in the sandbox. */
export const SCRIPT_READ_FIELDS = Object.freeze([...CROSS.scriptReadFields])
/** ⭐⭐ (2026-12-13, path 69-99 M3) the most closed periods back one read reaches (`bar.tf(code, src, k)`,
 *  `crossContext.json::scriptReadBackMax`). */
export const SCRIPT_READ_BACK_MAX = CROSS.scriptReadBackMax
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
 * ⭐⭐ (2026-12-13, rank 4) THE DOCUMENT AS ONE INSTANCE'S SETTINGS MAKE IT: a symbol setting (`inputs[].scriptRead ===
 * 'symbol'`, `jsScriptAnswer.definitionFromScript`) is a read like a declared one, so the member's choice joins
 * `compute.symbols` and is fetched, decided and supplied by the same rules before the run (the prelude reads the same value
 * from `IN.inputs`). The server's twin is `alert_user_series.script_document_at`. The document itself when nothing is
 * added; memoised per document and choice, so a chart recomputing at the same settings gets the same object.
 * ⭐⭐ (2026-12-22) In a ported Deepvue program a choice that names market breadth ('ADV-NYSE', 'NYSE:ADV': the port's own
 * table, `deepvueReads.js`) is a UCT DATA read, so it joins `compute.data`, never `compute.symbols`.
 */
export function scriptDocumentAt(def, inputs) {
  if (!isScriptDoc(def) || !Array.isArray(def.inputs)) return def
  const have = scriptReadsOf(def)
  const table = portReadsOf(def)
  const data = Array.isArray(def.compute.data) ? def.compute.data : []
  const add = []
  const addData = []
  for (const spec of def.inputs) {
    if (!spec || spec.scriptRead !== 'symbol') continue
    const v = inputs && Object.prototype.hasOwnProperty.call(inputs, spec.key) ? inputs[spec.key] : spec.default
    if (typeof v !== 'string' || !v.trim()) continue
    const n = norm(v)
    const read = uctReadOf(table, n)
    if (read) { if (!data.includes(read) && !addData.includes(read)) addData.push(read); continue }
    if (!have.symbols.includes(n) && !add.includes(n)) add.push(n)
  }
  if (!add.length && !addData.length) return def
  const key = `${add.join(',')}|${addData.join(',')}`
  let byDef = _atMemo.get(def)
  if (!byDef) { byDef = new Map(); _atMemo.set(def, byDef) }
  if (!byDef.has(key)) byDef.set(key, { ...def, compute: { ...def.compute,
    ...(add.length ? { symbols: [...have.symbols, ...add] } : {}), ...(addData.length ? { data: [...data, ...addData] } : {}) } })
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
    // ⭐ (2026-12-22) a name of market breadth: the UCT data read that serves it
    const named = bad.map(breadthReadSentence).filter(Boolean).join(' ')
    return { guard: code, message: `This indicator declares ${bad.join(', ')}, a spelling the bar store cannot hold `
      + '(a US ticker of 1 to 5 letters, or a class share such as BRK.B), so it is not computed'
      + (named ? `. ${named.replace(/\.$/, '')}` : '') }
  }
  if (code === OTHER_SYMBOL_AMBIGUOUS) {
    const bad = symbols.filter((t) => CROSS.ambiguousBare.includes(t))
    // ⭐⭐ D1 (2026-12-12) an index's letters: the data registry names the UCT data read and the ETF that stands in
    const named = bad.map(indexSentence).filter(Boolean).join(' ')
    return { guard: code, message: `This indicator declares ${bad.join(', ')}, letters that also name a market index or `
      + 'commodity outside the bar store, so which instrument it means cannot be settled; it is not computed'
      + (named ? `. ${named.replace(/\.$/, '')}` : '') }
  }
  const badTf = timeframes.filter((t) => !SCRIPT_TIMEFRAMES.includes(t) && !SCRIPT_INTRABAR_MINUTES.includes(t))
  if (badTf.length) {
    return { guard: SCRIPT_TIMEFRAME_GUARD, message: `This indicator declares the timeframe ${badTf.join(', ')}; a `
      + `JavaScript indicator reads ${SCRIPT_TIMEFRAMES.join(' or ')} (the last closed period), so it is not computed` }
  }
  // ⭐⭐ D1 (2026-12-12) a declared `bar.data` id no source of the data registry owns: refused by name, as the server's
  // `script_server_lane.read_refusal` refuses it
  const data = isScriptDoc(def) && Array.isArray(def.compute.data) ? def.compute.data.filter((x) => typeof x === 'string') : []
  const unknown = data.map((d) => checkData(d)).find((v) => !v.served)
  if (unknown) return { guard: unknown.code, message: unknown.sentence.replace(/\.$/, '') }
  return null
}

/** The symbols the chart fetches for a script (none when its declaration is refused: nothing is fetched for it). */
export function scriptFetchSymbols(def) {
  if (!isScriptDoc(def) || scriptReadRefusal(def)) return []
  return scriptReadsOf(def).symbols
}

/** The key one read is supplied under: `<SYMBOL>|<TF>|<field>`, '' for the chart's own symbol / timeframe; a read `back`
 *  closed periods before the last one (2026-12-13) adds `|<back>`. */
export const readKey = (sym, tf, field, back = 0, inside = false) =>
  `${sym || ''}|${tf || ''}|${field}${inside ? '|now' : back > 0 ? `|${back}` : ''}`
/** ⭐⭐ (2026-12-20, SEC-15 measured on Deepvue) the 4th part of a read key that asks for THE DAY THE BAR IS INSIDE (a daily
 *  read only): a Deepvue program's daily accessor on an intraday chart, which Deepvue gives each bar its own day's values
 *  (a past day's final ones, the forming day's so far). Asked only by the Deepvue layer (`prelude.js::__dvAccessor`). */
export const READ_INSIDE = 'now'
/** ⭐⭐ (2026-12-20, SEC-06) THE DAILY BARS' OWN ARRAYS on an intraday chart (Deepvue's `daily.series`, `daily.index`):
 *  `|D|<field>|raw` is the chart symbol's daily frame, one value per DAILY bar (`time` in ms), and `|D|index|raw` is, per
 *  chart bar, the index of the day it is inside (READ_INSIDE's placement), -1 where that day is not held. ⭐⭐ (2026-12-22)
 *  `QQQ|D|<field>|raw` is another symbol's daily frame, by ITS OWN rows, -1 on a day it did not trade. Allowed wherever
 *  the daily read is declared (`scriptColumns.js` answers it off `ctx.dailyFrame`). */
export const READ_RAW = 'raw'
export const SCRIPT_RAW_FIELDS = Object.freeze(['open', 'high', 'low', 'close', 'volume', 'time', 'index'])

/** `{base, sym, tf, field, back}` of a read key (`back` 0 for the last closed period), or null for one that is not a key.
 *  `base` is the key of the same read at back 0: what the declaration supplies. */
/** ⭐⭐ (2026-12-13) A HELPER COMPUTED ON A HIGHER TIMEFRAME (`bar.tfTa`): a read whose field is `<name>(<src>,<len>)` or
 *  `<name>(<len>)` (`crossContext.json::scriptReadHelpers`), the formula lane's `tf(<name>(src, len), code)`. Its value, or
 *  null when the field is no such call. */
export const SCRIPT_READ_HELPERS = Object.freeze({ ...CROSS.scriptReadHelpers })
const HELPER_FIELD = /^([a-z]+)\((?:([a-z0-9]+),)?([1-9][0-9]{0,3})\)$/
// a derived source as the formula lane's own sum (it has no hl2 series): hl2 = (high + low) / 2, and so on
const SOURCE_PARTS = { hl2: ['high', 'low'], hlc3: ['high', 'low', 'close'], ohlc4: ['open', 'high', 'low', 'close'] }
function sourceTree(name) {
  const parts = SOURCE_PARTS[name]
  if (!parts) return { type: 'series', name }
  const sum = parts.map((p) => ({ type: 'series', name: p })).reduce((a, b) => ({ type: 'op', name: '+', args: [a, b] }))
  return { type: 'op', name: '/', args: [sum, { type: 'num', value: parts.length }] }
}
export function readHelperOf(field) {
  const m = HELPER_FIELD.exec(String(field))
  if (!m || !Object.prototype.hasOwnProperty.call(SCRIPT_READ_HELPERS, m[1])) return null
  const len = Number(m[3])
  if (len > CROSS.scriptReadHelperLenMax) return null
  const spec = SCRIPT_READ_HELPERS[m[1]]
  if (spec.series === 'src' ? !(m[2] && CROSS.scriptReadHelperSources.includes(m[2])) : m[2] !== undefined) return null
  return { name: m[1], fn: spec.fn, series: spec.series === 'src' ? [m[2]] : [...spec.series], src: m[2] || null, len }
}

/** ⭐⭐ (2026-12-13) THE LOWER TIMEFRAME'S BARS INSIDE EACH CHART BAR (`bar.intrabars(code, src)`): a read whose field is
 *  `<field>[]` (`time` included), the chart symbol's own, at a code of `SCRIPT_INTRABAR_CODES`. Its value per chart bar is
 *  the list of that field over the days inside the bar (`scriptColumns.js::intrabarColumn`). Allowed wherever the code's
 *  own read is declared. */
export const SCRIPT_INTRABAR_CODES = Object.freeze(['D', ...SCRIPT_INTRABAR_MINUTES])
export const SCRIPT_INTRABAR_FIELDS = Object.freeze(['open', 'high', 'low', 'close', 'volume', 'time'])
/** ⭐⭐ (2026-12-31) of the minutes alone: `minute` (New York, after midnight), and `[x]` for the extended hours too */
export const SCRIPT_INTRABAR_MINUTE_FIELDS = Object.freeze([...SCRIPT_INTRABAR_FIELDS, 'minute'])
export function intrabarFieldOf(field, tf = 'D') {
  const m = /^([a-z]+)\[(x?)\]$/.exec(String(field))
  if (!m || (tf === 'D' && m[2])) return null
  return (tf === 'D' ? SCRIPT_INTRABAR_FIELDS : SCRIPT_INTRABAR_MINUTE_FIELDS).includes(m[1]) ? m[1] : null
}

export function parseReadKey(key) {
  const parts = String(key).split('|')
  if (parts.length !== 3 && parts.length !== 4) return null
  const [sym, tf, field] = parts
  if (/\[x?\]$/.test(String(field))) {
    if (parts.length !== 3 || !intrabarFieldOf(field, tf)) return null
    return !sym && SCRIPT_INTRABAR_CODES.includes(tf)
      ? { base: `|${tf}|close`, sym, tf, field: intrabarFieldOf(field, tf), back: 0, intrabars: true, ...(String(field).endsWith('[x]') ? { extended: true } : {}) } : null
  }
  // a helper on a higher timeframe is allowed wherever that timeframe's own read is (its base is the close's)
  if (parts.length === 3 && tf && readHelperOf(field)) return { base: `${sym}|${tf}|close`, sym, tf, field, back: 0 }
  if (parts.length === 4 && parts[3] === READ_RAW) {
    return tf === 'D' && SCRIPT_RAW_FIELDS.includes(field)
      ? { base: `${sym}|${tf}|close`, sym, tf, field, back: 0, raw: true } : null
  }
  if (parts.length === 4 && parts[3] === READ_INSIDE) {
    // a daily read (any symbol), or (2026-12-21) a weekly or monthly read of the chart's own symbol
    if (!(tf === 'D' || (!sym && (tf === 'W' || tf === 'M')))) return null
    return { base: readHelperOf(field) ? `${sym}|${tf}|close` : `${sym}|${tf}|${field}`, sym, tf, field, back: 0, inside: true }
  }
  let back = 0
  if (parts.length === 4) {
    if (!/^[1-9][0-9]*$/.test(parts[3])) return null
    back = Number(parts[3])
    if (back > SCRIPT_READ_BACK_MAX || !tf) return null
  }
  // (2026-12-22) the start of a finished week or month of the chart's own symbol: allowed wherever its values are
  if (field === 'time') return !sym && (tf === 'W' || tf === 'M') ? { base: `|${tf}|close`, sym, tf, field, back, start: true } : null
  return { base: tf && readHelperOf(field) ? `${sym}|${tf}|close` : `${sym}|${tf}|${field}`, sym, tf, field, back }   // (2027-01-02) a helper k periods back too
}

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
export function readTree(sym, tf, field, back = 0, inside = false) {
  // (2026-12-13) `back` closed periods before the last one: the formula lane's `tf(src[k], code)`, the offset on the period's own bars
  const helper = readHelperOf(field)
  let node = helper
    ? { type: 'call', name: helper.fn, args: [...helper.series.map(sourceTree), { type: 'num', value: helper.len }] }
    : { type: 'series', name: field }
  if (back > 0) node = { type: 'offset', value: back, args: [node] }
  if (tf === SCRIPT_DAILY_READ) {
    if (sym) node = { type: 'sym', value: sym, args: [node] }
    return inside ? { type: 'tf', value: tf, inside: true, args: [node] } : { type: 'tf', value: tf, args: [node] }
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
export function readDefinition(def, sym, tf, field, back = 0, inside = false) {
  const key = readKey(sym, tf, field, back, inside)
  return { schemaVersion: 1, id: `__script-read:${def && def.id}:${key}`, version: 1,
    compute: { kind: 'ast', fn: `script-read:${key}`, rev: 1, ast: readTree(sym, tf, field, back, inside),
      ...(back > 0 && !readHelperOf(field) ? { budget: SCRIPT_READ_BUDGET } : {}) },
    meta: { name: key }, placement: { target: 'pane', pane: { height: 0.15 } }, inputs: [],
    plots: [{ key: 'v', label: key, style: 'line', role: 'primary' }] }
}
