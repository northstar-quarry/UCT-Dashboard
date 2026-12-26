// app/src/components/chart/pineExport/pineExport.js
//
// ─── ⭐⭐ G13 PINE EXPORT: A MEMBER'S UCT FORMULA INDICATOR, AS A PINE v6 SCRIPT ────────────────
//
//   exportPine(definition, { partial?, check? })
//     -> { ok: true, script, dropped: [{part, why}], fixed: [caption], notes: [text] }
//      | { ok: false, refusals: [{part, node, why}], sentence }
//
// ⛔⛔ NEVER A WRONG SCRIPT. Every node of the definition tree is translated by ONE row of the
// translator table below (`NODE_TABLE`, `OP_TABLE`, `CALL_TABLE`), or the node is REFUSED BY NAME
// (`REFUSED_NODES`, `REFUSED_CALLS`, `seriesRefusal`), with the reason. A part (a plot, a guide line, a
// paint, the drawing program) with a refused node is never exported quietly without it: the whole export
// is refused, and when the member asks for a partial export (`partial: true`) the part is left out and the
// script's header comment lists every part left out, and why.
//
// ⭐ WHY THE HELPERS (`uct_gt`, `uct_and`, `uct_sel`, ...). UCT's formula language is a {0, 1, unknown}
// number domain (`closedTable.json::_booleans`): a comparison is EXACT (IEEE) and an unknown operand makes it
// 0 (or unknown in a `meta.semantics: 2` document); `&&` / `||` / `!` / `?:` carry an unknown through; a
// condition is true when it is not 0. Pine compares floats with an absolute epsilon (`pineCompare.js`) and
// reads an unknown condition as false. So the script never uses Pine's own `>` / `and` / `?:` on a formula
// value: each operator is a small function that states UCT's rule in Pine, exactly (an exact comparison is
// the sign of the difference, `math.sign(a - b)`, which Pine computes without the epsilon). Every value is a
// Pine `float`, as every formula value is a number.
//
// ⭐ PROOF (G10-style, the export's own): `pineExportRoundTrip.test.js` runs every exported fixture through
// UCT's own Pine engine (`memberPaneDefinition`, both its lanes) and asserts it equals the formula's
// `computeHeadless` output bar by bar; `pineExportCheck.js` runs the same check in the browser before the
// script is shown. That is a check against UCT's Pine engine, never a claim about TradingView.

import { TABLE, formulaDataReadOf } from '../engine/ast/parse'
import { isBarPriceTree } from '../engine/ast/interpret'
import { outputTreeOf } from '../engine/outputType'
import { settingsOf } from '../builder/authoring/derivedSettings'
import { parseSlotId, nodeAt } from '../builder/authoring/slots'
import { collapseExpansions } from '../engine/ast/callExpansions'
import { semanticsOf, isPineImport, isPineOrigin } from '../engine/definitionSemantics'
import { SEMANTICS_UNKNOWN_PROPAGATES } from '../engine/ast/interpret'
import { isMemberSeriesTicker } from '../engine/memberSeries'

export const PINE_EXPORT_VERSION = 1
const LF = '\n'
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k)

// ─── refusals ────────────────────────────────────────────────────────────────────────────────

/** A refusal raised while translating one node: the node's name and why there is no exact Pine form. */
class NodeRefusal extends Error {
  constructor(node, why) {
    super(why)
    this.node = node
    this.why = why
  }
}
const refuse = (node, why) => { throw new NodeRefusal(node, why) }

/** The bar fields a formula reads, and their Pine names (the same built-in series). */
export const BAR_FIELDS = Object.freeze({ open: 'open', high: 'high', low: 'low', close: 'close', volume: 'volume' })

/** Node types with no exact Pine form, and why. */
export const REFUSED_NODES = Object.freeze({
  sym: 'reads another symbol. UCT lines that symbol\'s bars up with this chart\'s by exact bar time and never fills a gap; a Pine request for another symbol is resolved to an exchange and its bars on TradingView\'s side, which this export cannot check against UCT\'s own Pine engine',
  tf_live: 'reads the higher-timeframe period that is still forming, which repaints; this export only writes reads of closed periods',
  tf_merge: 'is a higher-timeframe read in the form a Pine import writes; the exporter writes only the formula language\'s own closed-period read',
  ltf: 'reads a lower timeframe\'s bars, which UCT supplies from its own intraday store; Pine\'s lower-timeframe request is not checked against it',
  str: 'is text decided when a symbol is chosen; a Pine script has no exact form for UCT\'s symbol fields',
  symtext: 'is text decided when a symbol is chosen; a Pine script has no exact form for UCT\'s symbol fields',
  textop: 'compares text decided when a symbol is chosen; a Pine script has no exact form for UCT\'s symbol fields',
})

/** Why a `series` name has no exact Pine form, or null for a bar field / a declared number input. */
function seriesRefusal(name, cx) {
  if (own(BAR_FIELDS, name)) return null
  if (cx.numberInputs.has(name)) return null
  if (name === 'self' || /^self[0-9]$/.test(name)) return 'is the running value of a recurrence, which this export does not write'
  if (TABLE.scalars && own(TABLE.scalars, name)) {
    return 'is a UCT data read (a figure UCT computes or holds for the symbol, such as fundamentals, ratings, options, short interest or a snapshot field); Pine has no such series'
  }
  if (TABLE.clock && own(TABLE.clock, name)) {
    return 'is a bar clock field. UCT reads it in New York time (and `time` in seconds), where Pine reads the exchange\'s time zone in milliseconds; the export does not translate the clock'
  }
  return 'is not a name this export knows'
}

// ─── literals and colours ────────────────────────────────────────────────────────────────────

/** A finite number as a Pine FLOAT literal (`50.0`, `0.998`, `1e-7`), parenthesised when negative. */
export function floatLit(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`floatLit: not a finite number: ${v}`)
  let s = String(Math.abs(v)).replace('e+', 'e')
  if (/^[0-9]+$/.test(s)) s = `${s}.0`
  return v < 0 || Object.is(v, -0) ? `(-${s})` : s
}

/** A whole number as a Pine INT literal. */
function intLit(v) {
  return v < 0 ? `(-${Math.abs(v)})` : String(v)
}

/** A Pine string literal. ⛔ No em dash reaches a member: written as a plain hyphen. */
export function strLit(s) {
  const t = String(s == null ? '' : s).replace(/—|–/g, '-').replace(/\\/g, '\\\\').replace(/"/g, '\\"')
    .replace(/[\r\n]+/g, ' ')
  return `"${t}"`
}

const HEX = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/
const RGBA = /^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)\s*(?:,\s*([0-9.]+)\s*)?\)$/

/** `{r, g, b, a}` (0..255 and 0..1) for a colour string, `{clear: true}` for transparent, or null. */
export function parseColour(raw) {
  if (typeof raw !== 'string') return null
  const s = raw.trim()
  if (s === 'transparent') return { clear: true }
  let m = HEX.exec(s)
  if (m) {
    let h = m[1]
    if (h.length === 3) h = h.split('').map((c) => c + c).join('')
    const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16)
    const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1
    return { r, g, b, a }
  }
  m = RGBA.exec(s)
  if (m) {
    const [r, g, b] = [m[1], m[2], m[3]].map(Number)
    const a = m[4] === undefined ? 1 : Number(m[4])
    if ([r, g, b].some((x) => !(x >= 0 && x <= 255)) || !(a >= 0 && a <= 1)) return null
    return { r: Math.round(r), g: Math.round(g), b: Math.round(b), a }
  }
  return null
}

const hex2 = (n) => n.toString(16).toUpperCase().padStart(2, '0')

/** A parsed colour (times an extra opacity) as a Pine colour expression, or `na` for a transparent one. */
export function colourLit(c, opacity = 1) {
  if (!c || c.clear) return 'na'
  const a = c.a * opacity
  if (a <= 0) return 'na'
  const base = `#${hex2(c.r)}${hex2(c.g)}${hex2(c.b)}`
  if (a >= 1) return base
  const transp = Math.round((1 - a) * 10000) / 100
  return `color.new(${base}, ${transp})`
}

// ─── the operator table ──────────────────────────────────────────────────────────────────────

/** The helper functions, by name: UCT's rules written in Pine. Only the ones a script uses are written. */
export const HELPERS = Object.freeze({
  uct_gt: 'uct_gt(float a, float b) => na(a) or na(b) ? 0.0 : math.sign(a - b) == 1 ? 1.0 : 0.0',
  uct_lt: 'uct_lt(float a, float b) => na(a) or na(b) ? 0.0 : math.sign(a - b) == -1 ? 1.0 : 0.0',
  uct_ge: 'uct_ge(float a, float b) => na(a) or na(b) ? 0.0 : math.sign(a - b) != -1 ? 1.0 : 0.0',
  uct_le: 'uct_le(float a, float b) => na(a) or na(b) ? 0.0 : math.sign(a - b) != 1 ? 1.0 : 0.0',
  uct_eq: 'uct_eq(float a, float b) => na(a) or na(b) ? 0.0 : math.sign(a - b) == 0 ? 1.0 : 0.0',
  uct_ne: 'uct_ne(float a, float b) => na(a) or na(b) ? 0.0 : math.sign(a - b) != 0 ? 1.0 : 0.0',
  // a `meta.semantics: 2` document: a comparison with an unknown operand is unknown
  uct_gt2: 'uct_gt2(float a, float b) => na(a) or na(b) ? na : math.sign(a - b) == 1 ? 1.0 : 0.0',
  uct_lt2: 'uct_lt2(float a, float b) => na(a) or na(b) ? na : math.sign(a - b) == -1 ? 1.0 : 0.0',
  uct_ge2: 'uct_ge2(float a, float b) => na(a) or na(b) ? na : math.sign(a - b) != -1 ? 1.0 : 0.0',
  uct_le2: 'uct_le2(float a, float b) => na(a) or na(b) ? na : math.sign(a - b) != 1 ? 1.0 : 0.0',
  uct_eq2: 'uct_eq2(float a, float b) => na(a) or na(b) ? na : math.sign(a - b) == 0 ? 1.0 : 0.0',
  uct_ne2: 'uct_ne2(float a, float b) => na(a) or na(b) ? na : math.sign(a - b) != 0 ? 1.0 : 0.0',
  uct_and: 'uct_and(float a, float b) => na(a) or na(b) ? na : math.sign(a) != 0 and math.sign(b) != 0 ? 1.0 : 0.0',
  uct_or: 'uct_or(float a, float b) => na(a) or na(b) ? na : math.sign(a) != 0 or math.sign(b) != 0 ? 1.0 : 0.0',
  uct_not: 'uct_not(float a) => na(a) ? na : math.sign(a) != 0 ? 0.0 : 1.0',
  uct_sel: 'uct_sel(float t, float a, float b) => na(t) ? na : math.sign(t) != 0 ? a : b',
  // the bar a condition is true on (a marker draws where the value is above zero, `markerPrimitive.marks`)
  uct_on: 'uct_on(float x) => not na(x) and math.sign(x) != 0',
  uct_mark: 'uct_mark(float x) => not na(x) and math.sign(x) == 1',
  uct_is: 'uct_is(float x, float k) => not na(x) and math.sign(x - k) == 0',
  uct_round: 'uct_round(float x) => na(x) ? na : math.sign(x) * math.floor(math.abs(x) + 0.5)',
  uct_sqrt: 'uct_sqrt(float x) => na(x) or x < 0 ? na : math.sqrt(x)',
  uct_ln: 'uct_ln(float x) => na(x) or math.sign(x) != 1 ? na : math.log(x)',
  uct_log10: 'uct_log10(float x) => na(x) or math.sign(x) != 1 ? na : math.log10(x)',
  uct_acos: 'uct_acos(float x) => na(x) or x < -1 or x > 1 ? na : math.acos(x)',
  uct_asin: 'uct_asin(float x) => na(x) or x < -1 or x > 1 ? na : math.asin(x)',
  uct_cross_over: 'uct_cross_over(float a, float b) => na(a) or na(b) or na(a[1]) or na(b[1]) ? na : math.sign(a - b) == 1 and math.sign(a[1] - b[1]) != 1 ? 1.0 : 0.0',
  uct_cross_under: 'uct_cross_under(float a, float b) => na(a) or na(b) or na(a[1]) or na(b[1]) ? na : math.sign(a - b) == -1 and math.sign(a[1] - b[1]) != -1 ? 1.0 : 0.0',
  // `crossAny(a, b)` is Pine's own `ta.cross`, `na` where this bar's pair or the one before it is not known. The call is made
  // on a line of its own, so it runs on every bar whatever the test answers.
  uct_cross_any: [
    'uct_cross_any(float a, float b) =>',
    '    bool hit = ta.cross(a, b)',
    '    na(a) or na(b) or na(a[1]) or na(b[1]) ? na : hit ? 1.0 : 0.0',
  ].join('\n'),
  // `barssince(cond, n)`, as `interpret.js::barsSince` computes it: capped at n, and n only once n
  // readable condition bars were seen; an unknown condition bar restarts the count
  uct_barssince: [
    'uct_barssince(float c, int n) =>',
    '    var float since = na',
    '    var int run = 0',
    '    float out = na',
    '    if na(c)',
    '        since := na',
    '        run := 0',
    '    else',
    '        run := run < n ? run + 1 : n',
    '        if math.sign(c) != 0',
    '            since := 0',
    '        else if not na(since)',
    '            since := since < n ? since + 1 : n',
    '        out := not na(since) ? since : run >= n ? n : na',
    '    out',
  ].join(LF),
  // `valuewhen(cond, src, n)`, as `interpret.js::valueWhen` computes it: the value at the newest true
  // bar within n bars, unknown once that bar leaves the window; an unknown condition bar clears it
  uct_valuewhen: [
    'uct_valuewhen(float c, float s, int n) =>',
    '    var float since = na',
    '    var float held = na',
    '    float out = na',
    '    if na(c)',
    '        since := na',
    '        held := na',
    '    else',
    '        if math.sign(c) != 0',
    '            since := 0',
    '            held := s',
    '        else if not na(since)',
    '            since := since < n ? since + 1 : n',
    '        if not na(since) and since < n',
    '            out := held',
    '    out',
  ].join(LF),
  // `highest` / `lowest` as UCT computes them (`interpret.js::FINITE_WINDOW`, `NA.FINITE`): the last n known
  // values, as Pine's built-ins read them, and no value until n known values have been seen (the built-in
  // runs on every bar, outside the choice)
  uct_highest: ['uct_highest(float x, int n) =>', '    float h = ta.highest(x, n)', '    var int seen = 0',
    '    seen += na(x) ? 0 : 1', '    seen >= n ? h : na'].join(LF),
  uct_lowest: ['uct_lowest(float x, int n) =>', '    float l = ta.lowest(x, n)', '    var int seen = 0',
    '    seen += na(x) ? 0 : 1', '    seen >= n ? l : na'].join(LF),
  // Wilder's true range as UCT's `atr` reads it: no value on the first bar (no previous close)
  uct_true_range: 'uct_true_range(float h, float l, float c) => na(c[1]) ? na : math.max(h - l, math.abs(h - c[1]), math.abs(l - c[1]))',
})

/** Each formula operator: the Pine it is written as. `helper` names a `HELPERS` entry (`2` suffixed in a
 *  semantics 2 document where the rule differs). */
export const OP_TABLE = Object.freeze({
  '+': { infix: '+' },
  '-': { infix: '-' },
  '*': { infix: '*' },
  '/': { infix: '/' },
  '>': { helper: 'uct_gt', semantics2: 'uct_gt2' },
  '<': { helper: 'uct_lt', semantics2: 'uct_lt2' },
  '>=': { helper: 'uct_ge', semantics2: 'uct_ge2' },
  '<=': { helper: 'uct_le', semantics2: 'uct_le2' },
  '==': { helper: 'uct_eq', semantics2: 'uct_eq2' },
  '!=': { helper: 'uct_ne', semantics2: 'uct_ne2' },
  '&&': { helper: 'uct_and' },
  '||': { helper: 'uct_or' },
  '!': { helper: 'uct_not' },
  'u-': { prefix: '-' },
  '?:': { helper: 'uct_sel' },
})

// ─── the call table ──────────────────────────────────────────────────────────────────────────

const ta = (fn) => (a) => `ta.${fn}(${a.join(', ')})`
const call = (fn) => (a) => `${fn}(${a.join(', ')})`
const bool = (expr) => `(${expr} ? 1.0 : 0.0)`

/** The formula's `(high, low, close)` arguments as exactly those bar fields (the form whose Pine built-in
 *  reads the chart's own bars), or null. */
const isField = (n, f) => isObj(n) && n.type === 'series' && n.name === f
const hlcArgs = (nodes) => isField(nodes[0], 'high') && isField(nodes[1], 'low') && isField(nodes[2], 'close')
const barFieldArg = (n) => isObj(n) && n.type === 'series' && own(BAR_FIELDS, n.name)
const NEEDS_HLC = 'is exported only over the bar\'s own high, low and close (the form a Pine built-in reads); over other series UCT holds its average across a gap, where Pine restarts it'
const NEEDS_FIELD = 'is exported only over one of the bar\'s own fields (open, high, low, close, volume): over a computed series UCT starts and holds it on the bars where that series is known, which Pine does not do the same way'

/**
 * Every formula function this export writes, with its Pine form. `emit(args, nodes)` gets the Pine
 * expressions of the arguments (a window argument as an INT expression) and the argument nodes;
 * `guard(nodes, cx)` returns a reason when this use has no exact Pine form, or null. Each row is checked
 * by a round-trip fixture (`pineExportRoundTrip.test.js` asserts every row has one).
 */
export const CALL_TABLE = Object.freeze({
  sma: { emit: ta('sma') },
  ema: { emit: ta('ema') },
  rma: { emit: ta('rma') },
  wma: { emit: ta('wma') },
  hma: { emit: ta('hma'), guard: (nodes) => (barFieldArg(nodes[0]) ? null : NEEDS_FIELD) },
  highest: { emit: call('uct_highest'), helpers: ['uct_highest'] },
  lowest: { emit: call('uct_lowest'), helpers: ['uct_lowest'] },
  sum: { emit: call('math.sum') },
  stdev: { emit: ta('stdev') },
  dev: { emit: ta('dev') },
  median: { emit: ta('median') },
  change: { emit: ta('change') },
  highestbars: {
    emit: (a) => `(-ta.highestbars(${a.join(', ')}))`,
    guard: (nodes) => (isBarPriceTree(nodes[0]) ? null
      : 'over a series that is not a bar price: where two bars of the window tie, UCT\'s formula does not settle which bar it names and withholds the bar, where Pine names the newest'),
  },
  lowestbars: {
    emit: (a) => `(-ta.lowestbars(${a.join(', ')}))`,
    guard: (nodes) => (isBarPriceTree(nodes[0]) ? null
      : 'over a series that is not a bar price: where two bars of the window tie, UCT\'s formula does not settle which bar it names and withholds the bar, where Pine names the newest'),
  },
  rising: { emit: (a) => bool(`ta.rising(${a.join(', ')})`), guard: (nodes) => (barFieldArg(nodes[0]) ? null : NEEDS_FIELD) },
  falling: { emit: (a) => bool(`ta.falling(${a.join(', ')})`), guard: (nodes) => (barFieldArg(nodes[0]) ? null : NEEDS_FIELD) },
  barssince: { emit: call('uct_barssince'), helpers: ['uct_barssince'] },
  valuewhen: { emit: call('uct_valuewhen'), helpers: ['uct_valuewhen'] },
  crossOver: { emit: call('uct_cross_over'), helpers: ['uct_cross_over'] },
  crossUnder: { emit: call('uct_cross_under'), helpers: ['uct_cross_under'] },
  crossAny: { emit: call('uct_cross_any'), helpers: ['uct_cross_any'] },
  abs: { emit: call('math.abs') },
  min: { emit: call('math.min') },
  max: { emit: call('math.max') },
  sign: { emit: call('math.sign') },
  round: { emit: call('uct_round'), helpers: ['uct_round'] },
  floor: { emit: call('math.floor') },
  ceil: { emit: call('math.ceil') },
  sqrt: { emit: call('uct_sqrt'), helpers: ['uct_sqrt'] },
  ln: { emit: call('uct_ln'), helpers: ['uct_ln'] },
  log10: { emit: call('uct_log10'), helpers: ['uct_log10'] },
  sin: { emit: call('math.sin') },
  cos: { emit: call('math.cos') },
  tan: { emit: call('math.tan') },
  atan: { emit: call('math.atan') },
  acos: { emit: call('uct_acos'), helpers: ['uct_acos'] },
  asin: { emit: call('uct_asin'), helpers: ['uct_asin'] },
  na: { emit: (a) => bool(`na(${a[0]})`) },
  nz: { emit: call('nz') },
  // UCT's `atr` is Wilder's, seeded where a true range is first defined (bar 1): `ta.rma` over that range
  atr: { emit: (a) => `ta.rma(uct_true_range(high, low, close), ${a[3]})`, helpers: ['uct_true_range'],
    guard: (nodes) => (hlcArgs(nodes) ? null : NEEDS_HLC) },
  atrPine: { emit: (a) => `ta.atr(${a[3]})`, guard: (nodes) => (hlcArgs(nodes) ? null : NEEDS_HLC) },
  rsi: { emit: ta('rsi'), guard: (nodes) => (barFieldArg(nodes[0]) ? null : NEEDS_FIELD) },
  cci: { emit: (a) => `ta.cci(hlc3, ${a[3]})`, guard: (nodes) => (hlcArgs(nodes) ? null : NEEDS_HLC) },
  williamsR: { emit: (a) => `ta.wpr(${a[3]})`, guard: (nodes) => (hlcArgs(nodes) ? null : NEEDS_HLC) },
  stochPine: { emit: (a) => `ta.stoch(close, high, low, ${a[3]})`, guard: (nodes) => (hlcArgs(nodes) ? null : NEEDS_HLC) },
  macd: { emit: (a) => `(ta.ema(${a[0]}, ${a[1]}) - ta.ema(${a[0]}, ${a[2]}))`, guard: (nodes) => (barFieldArg(nodes[0]) ? null : NEEDS_FIELD) },
})

const NOT_CHECKED = 'has no Pine form in this export yet: none has been checked against UCT\'s own Pine engine'

/** Every other function of the formula language, and why it is not exported. */
export const REFUSED_CALLS = Object.freeze({
  accum: 'is a running value UCT restarts over a bounded window on every bar (so its value never depends on how much history was loaded); a Pine `var` runs once from the first bar, so the two are different numbers',
  accum2: 'is a set of linked running values UCT restarts over a bounded window on every bar; a Pine `var` runs once from the first bar, so the two are different numbers',
  accum3: 'is a set of linked running values UCT restarts over a bounded window on every bar; a Pine `var` runs once from the first bar, so the two are different numbers',
  accum4: 'is a set of linked running values UCT restarts over a bounded window on every bar; a Pine `var` runs once from the first bar, so the two are different numbers',
  cum: 'is a running total over the history UCT loaded; TradingView totals over its own whole history, so the two are different numbers',
  barsAgo: 'reads a value a computed number of bars back within UCT\'s own bounded window; it has no exact Pine form here',
  cumFrom: 'is a running total from a UCT session anchor; it has no exact Pine form here',
  // E1 (#3666) added the running extremes and the anchored running total to the closed table; like `cum`,
  // each is a value over whatever history UCT loaded, so it is refused here by name, never translated.
  cummax: 'is the highest value over the history UCT loaded; TradingView reads its own whole history, so an earlier, higher value can enter there and the two are different numbers',
  cummin: 'is the lowest value over the history UCT loaded; TradingView reads its own whole history, so an earlier, lower value can enter there and the two are different numbers',
  cummaxSince: 'is the highest value since the last bar a condition was true inside the history UCT loaded; before that bar UCT has no value and TradingView may have one, so it has no exact Pine form here',
  cumminSince: 'is the lowest value since the last bar a condition was true inside the history UCT loaded; before that bar UCT has no value and TradingView may have one, so it has no exact Pine form here',
  cumSince: 'is a running total from the last bar a condition was true inside the history UCT loaded; before that bar UCT has no value and TradingView may have one, so it has no exact Pine form here',
  pivothigh: 'is placed on the pivot bar itself, reading bars after it; Pine\'s `ta.pivothigh` answers only once the pivot is confirmed, so the two sit on different bars',
  pivotlow: 'is placed on the pivot bar itself, reading bars after it; Pine\'s `ta.pivotlow` answers only once the pivot is confirmed, so the two sit on different bars',
  vwap: 'is UCT\'s session VWAP, anchored to the New York regular session; it is not exported',
  vwapOf: 'is UCT\'s session VWAP, anchored to the New York regular session; it is not exported',
  avwap: 'is UCT\'s anchored VWAP from a chart-time anchor; it is not exported',
  vwapAnchor: 'is UCT\'s condition-anchored VWAP; it has no exact Pine form here',
  vwapAnchorDev: 'is UCT\'s condition-anchored VWAP band; it has no exact Pine form here',
  sessionOpen: 'reads UCT\'s New York regular session; it is not exported',
  sessionHigh: 'reads UCT\'s New York regular session; it is not exported',
  sessionLow: 'reads UCT\'s New York regular session; it is not exported',
  openingRangeHigh: 'reads UCT\'s New York regular session; it is not exported',
  openingRangeLow: 'reads UCT\'s New York regular session; it is not exported',
  obvN: 'is UCT\'s windowed on-balance volume, which reads the bars directly; it has no exact Pine form here',
  pvtN: 'is UCT\'s windowed price-volume trend, which reads the bars directly; it has no exact Pine form here',
  aroonUp: 'reads the bars directly in UCT\'s own window convention; it has no exact Pine form here',
  aroonDown: 'reads the bars directly in UCT\'s own window convention; it has no exact Pine form here',
  bop: 'reads the bars directly in UCT\'s own window convention; it has no exact Pine form here',
  adx: 'is UCT\'s ADX, whose smoothing differs from Pine\'s `ta.dmi` (measured: they disagree on the same bars)',
  plusDI: 'is UCT\'s +DI, whose smoothing differs from Pine\'s `ta.dmi` (measured: they disagree on the same bars)',
  minusDI: 'is UCT\'s -DI, whose smoothing differs from Pine\'s `ta.dmi` (measured: they disagree on the same bars)',
  mfi: 'is UCT\'s own money flow convention, not Pine\'s `ta.mfi`',
  stoch: 'is UCT\'s own stochastic convention, not Pine\'s `ta.stoch`',
  percentrank: 'compares inside its window exactly in UCT and with an epsilon in Pine, so the two can rank a tie differently',
  boolNaWithheld: 'is an engine marker for withheld bars; it has no Pine form',
  tieNewest: 'is an engine marker for a tie rule; it has no Pine form',
  refusedArm: 'is a branch the engine already refused; it has no Pine form',
  valuewhenOccurrence: NOT_CHECKED,
  mfiPine: NOT_CHECKED,
  alma: NOT_CHECKED,
  rci: NOT_CHECKED,
  bbw: NOT_CHECKED,
  percentileLinearInterpolation: NOT_CHECKED,
  percentileNearestRank: NOT_CHECKED,
  donchianUpper: NOT_CHECKED,
  donchianMiddle: NOT_CHECKED,
  donchianLower: NOT_CHECKED,
  ichimokuTenkan: NOT_CHECKED,
  ichimokuKijun: NOT_CHECKED,
  ichimokuSpanA: NOT_CHECKED,
  ichimokuSpanB: NOT_CHECKED,
  ichimokuChikou: NOT_CHECKED,
  exp: 'overflows to an infinite value in Pine where UCT answers unknown, and Pine cannot test for an infinite value',
  pow: 'overflows to an infinite value in Pine where UCT answers unknown, and Pine cannot test for an infinite value',
  sinh: 'has no Pine built-in, and a rewrite through `math.exp` is not the same number',
  mod: NOT_CHECKED,
  idiv: NOT_CHECKED,
})

/** The higher timeframes a formula `tf` read is written for (the formula language's closed-period read is
 *  Pine's `request.security(..., expr[1], lookahead = barmerge.lookahead_on)`). */
export const TF_CODES = Object.freeze({ W: 'W', M: 'M' })

/** Every node type of the formula grammar, and how this export answers it. */
export const NODE_TABLE = Object.freeze({
  num: 'a float literal (a setting\'s number becomes its input)',
  series: 'a bar field (`open`, `high`, `low`, `close`, `volume`) or a declared number input',
  op: 'OP_TABLE',
  call: 'CALL_TABLE',
  offset: 'the history operator `x[n]`',
  tf: 'request.security on the chart symbol, the period before (`expr[1]`, look-ahead on): the last closed period',
  ...REFUSED_NODES,
})

// ─── emission ────────────────────────────────────────────────────────────────────────────────

/** One block of statements and its memo of already-written expressions (a function body is a scope). */
function newScope() {
  return { lines: [], memo: new Map() }
}

function hoist(cx, scope, expr) {
  if (scope.memo.has(expr)) return scope.memo.get(expr)
  cx.counter += 1
  const name = `t${cx.counter}`
  scope.lines.push(`float ${name} = ${expr}`)
  scope.memo.set(expr, name)
  return name
}

const pathKey = (output, segs) => `${output}#${segs.join('.')}`

/** The window (int) argument at `segs`: a setting's input, or the literal. */
function emitInt(n, segs, cx) {
  const at = cx.settingAt.get(pathKey(cx.output, segs))
  if (at) { cx.usedSettings.add(at.name); return at.name }
  if (!isObj(n) || n.type !== 'num' || !Number.isInteger(n.value)) {
    refuse('window', 'a window length that is not a whole-number literal has no exact Pine form here')
  }
  return intLit(n.value)
}

function emitNode(n, segs, cx, scope) {
  if (!isObj(n)) refuse('node', 'is not a formula node')
  const kids = Array.isArray(n.args) ? n.args : []
  switch (n.type) {
    case 'num': {
      const at = cx.settingAt.get(pathKey(cx.output, segs))
      if (at) { cx.usedSettings.add(at.name); return at.negated ? `(-${at.name})` : at.name }
      return floatLit(n.value)
    }
    case 'series': {
      const why = seriesRefusal(n.name, cx)
      if (why) refuse(`\`${n.name}\``, why)
      if (own(BAR_FIELDS, n.name)) return BAR_FIELDS[n.name]
      cx.usedNumberInputs.add(n.name)
      return cx.numberInputs.get(n.name)
    }
    case 'op': {
      const row = OP_TABLE[n.name]
      if (!row) refuse(`operator \`${n.name}\``, 'is not an operator this export knows')
      const a = kids.map((k, i) => emitNode(k, [...segs, i], cx, scope))
      if (row.infix) return `(${a[0]} ${row.infix} ${a[1]})`
      if (row.prefix) return `(${row.prefix}${a[0]})`
      const helper = cx.semantics2 && row.semantics2 ? row.semantics2 : row.helper
      cx.helpers.add(helper)
      return `${helper}(${a.join(', ')})`
    }
    case 'offset': {
      const k = cx.settingAt.get(pathKey(cx.output, [...segs, 'n']))
      let back
      if (k) { cx.usedSettings.add(k.name); back = k.name } else {
        if (!Number.isInteger(n.value) || n.value < 1) refuse('`[n]`', 'reads a number of bars back that is not a whole number of at least 1')
        back = intLit(n.value)
      }
      const child = kids[0]
      let base = emitNode(child, [...segs, 0], cx, scope)
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(base)) base = hoist(cx, scope, base)
      return `${base}[${back}]`
    }
    case 'call': {
      if (own(REFUSED_CALLS, n.name)) refuse(`\`${n.name}\``, REFUSED_CALLS[n.name])
      const row = CALL_TABLE[n.name]
      const spec = TABLE.functions && TABLE.functions[n.name]
      if (!row || !spec) refuse(`\`${n.name}\``, 'is not a formula function this export knows')
      if (row.guard) {
        const why = row.guard(kids, cx)
        if (why) refuse(`\`${n.name}\``, why)
      }
      const a = kids.map((k, i) => (spec.args[i] === 'int' ? emitInt(k, [...segs, i], cx) : emitNode(k, [...segs, i], cx, scope)))
      for (const h of row.helpers || []) cx.helpers.add(h)
      // ⭐ HOISTED: every call is a statement of its own, run on every bar (a Pine built-in or a helper
      // with state must be), whatever branch reads it
      return hoist(cx, scope, row.emit(a, kids))
    }
    case 'tf': {
      const code = TF_CODES[String(n.value)]
      if (!code) refuse(`timeframe \`${n.value}\``, 'is a higher-timeframe read this export only writes for a week (`W`) or a month (`M`)')
      if (cx.inTf) refuse('a timeframe read inside another one', 'has no exact Pine form here')
      const body = newScope()
      cx.inTf = true
      let result
      try {
        result = emitNode(kids[0], [...segs, 0], cx, body)
      } finally { cx.inTf = false }
      cx.tfCounter += 1
      const fn = `uct_tf${cx.tfCounter}`
      cx.functions.push([`${fn}() =>`, ...body.lines.map((l) => `    ${l}`), `    ${result}`].join(LF))
      return hoist(cx, scope, `request.security(syminfo.tickerid, ${strLit(code)}, ${fn}()[1], lookahead = barmerge.lookahead_on)`)
    }
    default:
      if (own(REFUSED_NODES, n.type)) {
        const what = n.type === 'sym' ? `\`${String(n.value)}\`` : `a \`${n.type}\` node`
        if (n.type === 'sym') {
          const t = String(n.value).trim().toUpperCase()
          if (formulaDataReadOf(t)) {
            refuse(what, `is a UCT data read (${formulaDataReadOf(t).family || 'UCT data'}); Pine has no such series`)
          }
          if (isMemberSeriesTicker(t)) refuse(what, 'is a member series held by UCT; Pine has no such series')
        }
        refuse(what, REFUSED_NODES[n.type])
      }
      refuse(`a \`${n.type}\` node`, 'is not a formula node type this export knows')
  }
  return 'na'
}

// ─── settings ────────────────────────────────────────────────────────────────────────────────

/** Is the slot at `segs` of `tree` outside every call expansion (so the stored tree holds the same number
 *  at the same path)? */
function outsideExpansions(tree, segs) {
  let cur = collapseExpansions(tree)
  for (const s of segs) {
    if (s === 'n') return true
    if (isObj(cur) && cur.type === 'call' && !own(TABLE.functions || {}, cur.name)) return false
    if (!isObj(cur) || !Array.isArray(cur.args)) return false
    cur = cur.args[s]
  }
  return true
}

function settingsPlan(def) {
  const plan = { list: [], at: new Map(), fixed: [] }
  let list = []
  try { list = settingsOf(def) } catch { list = [] }
  let k = 0
  for (const s of list) {
    const places = []
    let ok = true
    for (const id of s.slots) {
      const p = parseSlotId(id)
      if (!p) { ok = false; break }
      const tree = outputTreeOf(def, p.output)
      if (!isObj(tree) || !outsideExpansions(tree, p.segs)) { ok = false; break }
      const offset = p.segs[p.segs.length - 1] === 'n'
      const node = nodeAt(tree, offset ? p.segs.slice(0, -1) : p.segs)
      const held = offset ? (isObj(node) && node.type === 'offset' ? node.value : undefined) : (isObj(node) && node.type === 'num' ? node.value : undefined)
      if (held !== Math.abs(s.value)) { ok = false; break }
      places.push(p)
    }
    if (!ok || !places.length) { plan.fixed.push(s.caption); continue }
    k += 1
    const name = `s${k}`
    const entry = { name, setting: s, negated: !!s.negated }
    plan.list.push(entry)
    for (const p of places) plan.at.set(pathKey(p.output, p.segs), entry)
  }
  return plan
}

function settingLine(e) {
  const s = e.setting
  const title = strLit(s.caption || 'Setting')
  if (s.whole) return `${e.name} = input.int(${intLit(s.value)}, ${title}, minval = 1)`
  const bound = s.negated ? ', maxval = 0' : ', minval = 0'
  return `${e.name} = input.float(${floatLit(s.value)}, ${title}${bound})`
}

// ─── presentation ────────────────────────────────────────────────────────────────────────────

const PLOT_STYLE = Object.freeze({ line: 'plot.style_line', stepline: 'plot.style_stepline', histogram: 'plot.style_histogram', area: 'plot.style_area' })
const SHAPES = Object.freeze({ circle: 'shape.circle', square: 'shape.square', arrowUp: 'shape.arrowup', arrowDown: 'shape.arrowdown', triangleUp: 'shape.triangleup', triangleDown: 'shape.triangledown', diamond: 'shape.diamond', cross: 'shape.cross', xcross: 'shape.xcross', flag: 'shape.flag', labelUp: 'shape.labelup', labelDown: 'shape.labeldown' })
const LOCATIONS = Object.freeze({ aboveBar: 'location.abovebar', belowBar: 'location.belowbar' })
const HLINE_STYLE = Object.freeze({ solid: 'hline.style_solid', dotted: 'hline.style_dotted', sparseDotted: 'hline.style_dotted', dashed: 'hline.style_dashed', largeDashed: 'hline.style_dashed' })
const PLOT_KEYS = new Set(['key', 'label', 'style', 'color', 'width', 'role', 'legend', 'hidden', 'colorMode', 'colorPalette', 'colorUp', 'colorDown', 'marker', 'levels', 'lineStyle', 'sparse', 'endLabel'])
const MARKER_KEYS = new Set(['shape', 'position', 'size', 'text', 'textFrom', 'pine', 'char', 'textColor'])
const PAINT_KEYS = new Set(['kind', 'title', 'colorMode', 'colorUp', 'colorDown', 'colorPalette', 'opacity'])
/** Top-level parts of a definition that carry nothing drawn (identity, prose, the Builder's expectations). */
const QUIET_KEYS = new Set(['schemaVersion', 'id', 'version', 'meta', 'placement', 'inputs', 'plots', 'compute', 'paints', 'objects', 'expectations'])

function markerSize(n) {
  if (!Number.isFinite(n)) return 'size.small'
  if (n <= 0.5) return 'size.tiny'
  if (n <= 1) return 'size.small'
  if (n <= 2) return 'size.normal'
  if (n <= 3) return 'size.large'
  return 'size.huge'
}

/** A colour field of a plot: `$key` (a colour input) or a literal. */
function colourField(raw, cx, part) {
  if (typeof raw === 'string' && raw.startsWith('$')) {
    const key = raw.slice(1)
    const inp = cx.inputsByKey.get(key)
    const c = inp && inp.type === 'color' ? parseColour(inp.default) : null
    if (!c) refuse(`colour \`${raw}\``, 'names a colour input this export cannot read')
    cx.usedColourInputs.add(key)
    return `in_${key}`
  }
  if (raw === undefined || raw === null) return null
  const c = parseColour(raw)
  if (!c) refuse(`colour ${JSON.stringify(raw)}`, `of ${part} is not a colour this export can write`)
  return colourLit(c)
}

function widthField(raw, cx) {
  if (typeof raw === 'string' && raw.startsWith('$')) {
    const key = raw.slice(1)
    const inp = cx.inputsByKey.get(key)
    if (!inp || !Number.isInteger(inp.default)) refuse(`width \`${raw}\``, 'names a width input this export cannot read')
    cx.usedWidthInputs.add(key)
    return `in_${key}`
  }
  if (Number.isInteger(raw) && raw >= 1) return String(raw)
  return null
}

/** The colour a plot point takes from another column (`colorMode: 'column:<key>'`), as UCT's chart picks
 *  it (`binder.pointColour`): a palette entry by whole index, else the plot's own colour; or the up /
 *  down pair, an unknown condition taking the down colour (no condition colour in a semantics 2 document). */
function columnColour(holder, base, cx, part, forPaint) {
  const mode = holder.colorMode
  if (mode === undefined) return base
  if (typeof mode !== 'string' || !mode.startsWith('column:')) refuse(`colour mode ${JSON.stringify(mode)}`, `of ${part} has no exact Pine form here`)
  const key = mode.slice('column:'.length)
  const col = cx.columnVar(key)
  const opacity = Number.isFinite(holder.opacity) ? holder.opacity : 1
  const lit = (raw) => {
    const c = parseColour(raw)
    if (!c) refuse(`colour ${JSON.stringify(raw)}`, `of ${part} is not a colour this export can write`)
    return colourLit(c, opacity)
  }
  // (lane U) a palette entry that is a colour setting is exported as that setting
  const entry = (raw) => (typeof raw === 'string' && raw.startsWith('$')
    ? (opacity < 1 ? lit((cx.inputsByKey.get(raw.slice(1)) || {}).default) : colourField(raw, cx, part)) : lit(raw))
  const none = forPaint ? 'na' : (base || 'na')
  if (Array.isArray(holder.colorPalette)) {
    cx.helpers.add('uct_is')
    let expr = none
    for (let i = holder.colorPalette.length - 1; i >= 0; i -= 1) expr = `uct_is(${col}, ${i}) ? ${entry(holder.colorPalette[i])} : ${expr}`
    return `(${expr})`
  }
  if (holder.colorUp !== undefined && holder.colorDown !== undefined) {
    cx.helpers.add('uct_on')
    const up = entry(holder.colorUp)
    const down = entry(holder.colorDown)
    const unknown = cx.semantics2 ? none : down
    return `(na(${col}) ? ${unknown} : uct_on(${col}) ? ${up} : ${down})`
  }
  refuse(`colour mode ${JSON.stringify(mode)}`, `of ${part} declares a colour rule (a gradient or a computed colour) this export does not write`)
  return base
}

// ─── the export ──────────────────────────────────────────────────────────────────────────────

function wholeRefusal(def) {
  if (!isObj(def)) return 'there is no indicator to export'
  const compute = isObj(def.compute) ? def.compute : {}
  if (compute.kind === 'runtime' || isPineOrigin(def) || isPineImport(def) || (def.meta && def.meta.naConditionFalse === true)) {
    return 'this indicator was imported from a Pine script, so its own Pine source is the script to use'
  }
  if (compute.kind === 'script') return 'this indicator is written in JavaScript, which has no Pine form'
  if (compute.kind !== 'ast') return 'this indicator is computed by UCT itself (not a formula), so it has no Pine form'
  return null
}

function sentenceOf(refusals) {
  const lines = refusals.map((r) => `${r.part}: ${r.node} ${r.why}.`)
  return `This indicator cannot be exported to Pine exactly. ${lines.join(' ')}`
}

/**
 * Export `def` as a Pine v6 script.
 *
 * @param {object} def a saved formula definition (`compute.kind: 'ast'`)
 * @param {{partial?: boolean, check?: boolean}} [opts]
 *   partial  leave out the parts that cannot be exported (listed in the header) instead of refusing
 *   check    the CHECK form: every output's value plotted plainly, in plot order, titled by its key, and no
 *            presentation (what `pineExportCheck.js` and the round-trip rail compare)
 */
export function exportPine(def, opts = {}) {
  const partial = opts.partial === true
  const check = opts.check === true
  let checkKeys = null
  if (check) {
    const member = exportPine(def, { partial })
    if (!member.ok) return member
    checkKeys = member.columns
  }
  const whole = wholeRefusal(def)
  if (whole) return { ok: false, refusals: [{ part: 'indicator', node: 'the indicator', why: whole }], sentence: `This indicator cannot be exported to Pine: ${whole}.` }

  const plots = Array.isArray(def.plots) ? def.plots.filter(isObj) : []
  const inputs = Array.isArray(def.inputs) ? def.inputs.filter(isObj) : []
  const inputsByKey = new Map(inputs.map((i) => [i.key, i]))
  const numberInputs = new Map()
  for (const i of inputs) {
    if ((i.type === 'number' || i.type === 'float' || i.type === 'int') && Number.isFinite(i.default) && /^[A-Za-z][A-Za-z0-9_]*$/.test(i.key)) {
      numberInputs.set(i.key, `in_${i.key}`)
    }
  }
  const semantics2 = semanticsOf(def) === SEMANTICS_UNKNOWN_PROPAGATES
  const placement = isObj(def.placement) ? def.placement : {}
  const settings = settingsPlan(def)

  // ── the parts, each translated in a throwaway context first so its refusals are known whole ──
  const treeKeys = plots.filter((p) => typeof p.key === 'string' && p.style !== 'hlines' && isObj(outputTreeOf(def, p.key))).map((p) => p.key)
  const refusals = []
  const parts = []           // {id, label, kind, plot?, paint?}
  for (const p of plots) {
    if (typeof p.key !== 'string') continue
    if (p.style === 'hlines') { parts.push({ id: `hlines:${p.key}`, label: `the guide lines "${p.label || p.key}"`, kind: 'hlines', plot: p }); continue }
    if (!isObj(outputTreeOf(def, p.key))) {
      refusals.push({ part: `the plot "${p.label || p.key}"`, node: 'the plot', why: 'has no formula tree' })
      continue
    }
    parts.push({ id: `plot:${p.key}`, label: p.hidden === true ? `the helper value "${p.label || p.key}"` : `the plot "${p.label || p.key}"`, kind: 'plot', plot: p })
  }
  ;(Array.isArray(def.paints) ? def.paints : []).forEach((pt, i) => {
    parts.push({ id: `paint:${i}`, label: `the ${pt && pt.kind === 'barcolor' ? 'bar colours' : 'background colours'} "${(pt && pt.title) || `paint ${i + 1}`}"`, kind: 'paint', paint: pt })
  })
  if (def.objects !== undefined && def.objects !== null) {
    refusals.push({ part: 'the drawings', node: 'the drawing program (labels, tables, lines)', why: 'is drawn by UCT\'s object lane, which this export does not translate', id: 'objects' })
  }
  const compute = def.compute || {}
  for (const k of ['runtimeColours', 'runtimeObjects']) {
    if (compute[k]) refusals.push({ part: 'the run half', node: `\`${k}\``, why: 'is computed by UCT\'s Pine run, which this export does not translate', id: k })
  }
  for (const k of Object.keys(def)) {
    if (!QUIET_KEYS.has(k) && def[k] !== undefined && def[k] !== null && !(Array.isArray(def[k]) && !def[k].length)) {
      refusals.push({ part: `the indicator's \`${k}\``, node: `\`${k}\``, why: 'is a part this export does not translate', id: `key:${k}` })
    }
  }
  if (placement.target !== 'price' && placement.target !== 'pane') {
    return { ok: false, refusals: [{ part: 'the placement', node: `target ${JSON.stringify(placement.target)}`, why: 'is not a price overlay or a pane' }],
      sentence: 'This indicator cannot be exported to Pine: it is not placed over price or in a pane.' }
  }

  const makeCx = () => {
    const cx = {
      counter: 0, tfCounter: 0, inTf: false, output: null, semantics2,
      settingAt: settings.at, usedSettings: new Set(), numberInputs, usedNumberInputs: new Set(),
      helpers: new Set(), functions: [], inputsByKey, usedColourInputs: new Set(), usedWidthInputs: new Set(),
      main: newScope(), columns: new Map(),
    }
    cx.columnVar = (key) => {
      if (cx.columns.has(key)) return cx.columns.get(key)
      const tree = outputTreeOf(def, key)
      if (!treeKeys.includes(key) || !isObj(tree)) refuse(`column \`${key}\``, 'is read by a colour rule but has no formula tree')
      const was = cx.output
      cx.output = key
      let expr
      try { expr = emitNode(tree, [], cx, cx.main) } finally { cx.output = was }
      const name = `o_${key}`
      cx.main.lines.push(`float ${name} = ${expr}`)
      cx.columns.set(key, name)
      return name
    }
    return cx
  }

  /** Emit one part into `cx`; returns `{lines, dropped}` (presentation lines, and sub-parts left out). */
  const emitPart = (part, cx, allowDrop) => {
    const out = { lines: [], dropped: [] }
    if (part.kind === 'plot') {
      const p = part.plot
      if (check) {
        // the CHECK form plots exactly the columns the member's script computes, in plot order
        if (checkKeys && !checkKeys.includes(p.key)) return out
        out.lines.push(`plot(${cx.columnVar(p.key)}, ${strLit(p.key)})`)
        return out
      }
      // ⭐ a hidden helper column is written only where something drawn reads it (a colour rule, a paint)
      if (p.hidden === true) return out
      const v = cx.columnVar(p.key)
      for (const k of Object.keys(p)) {
        if (!PLOT_KEYS.has(k)) refuse(`\`${k}\``, `of ${part.label} is a plot field this export does not translate`)
      }
      const title = strLit(p.label || p.key)
      const base = colourField(p.color, cx, part.label)
      const width = widthField(p.width, cx)
      if (p.endLabel !== undefined) {
        if (!allowDrop) refuse('the end label', `of ${part.label} (its value written at the line's end) is drawn by UCT's chart; this export does not write it`)
        out.dropped.push({ part: `the end label of ${part.label}`, why: 'is drawn by UCT\'s chart; this export does not write it' })
      }
      if (p.style === 'markers') {
        const m = isObj(p.marker) ? p.marker : {}
        for (const k of Object.keys(m)) if (!MARKER_KEYS.has(k)) refuse(`\`marker.${k}\``, `of ${part.label} is a marker field this export does not translate`)
        const shape = SHAPES[m.shape]
        if (!shape) refuse(`marker shape ${JSON.stringify(m.shape)}`, `of ${part.label} has no Pine shape`)
        const loc = LOCATIONS[m.position || 'aboveBar']
        if (!loc) refuse(`marker position ${JSON.stringify(m.position)}`, `of ${part.label} is drawn on the bar's value, which a Pine shape has no exact location for`)
        if (m.textFrom !== undefined) {
          if (!allowDrop) refuse('the marker\'s value label', `of ${part.label} writes a value on each marker; a Pine shape's text is fixed`)
          out.dropped.push({ part: `the value label of ${part.label}`, why: 'writes a value on each marker; a Pine shape\'s text is fixed' })
        }
        const colour = columnColour(p, base, cx, part.label, false)
        cx.helpers.add('uct_mark')
        // (engine 152) a script's own mark goes back as it was written: its character, its words' colour, its size word
        const glyph = typeof m.char === 'string' && m.char ? m.char : null
        const args = [`uct_mark(${v})`, title, glyph ? `char = ${strLit(glyph)}` : `style = ${shape}`, `location = ${loc}`]
        if (colour) args.push(`color = ${colour}`)
        if (typeof m.text === 'string' && m.text) args.push(`text = ${strLit(m.text)}`)
        if (typeof m.textColor === 'string') args.push(`textcolor = ${colourField(m.textColor, cx, part.label)}`)
        args.push(`size = ${typeof m.pine === 'string' ? `size.${m.pine}` : markerSize(m.size)}`)
        out.lines.push(`${glyph ? 'plotchar' : 'plotshape'}(${args.join(', ')})`)
        return out
      }
      let style = PLOT_STYLE[p.style || 'line']
      if (!style) refuse(`plot style ${JSON.stringify(p.style)}`, `of ${part.label} has no exact Pine plot style here`)
      if (style === 'plot.style_line' && p.sparse === true) style = 'plot.style_linebr'
      const colour = columnColour(p, base, cx, part.label, false)
      const args = [v, title]
      if (colour) args.push(`color = ${colour}`)
      if (width) args.push(`linewidth = ${width}`)
      args.push(`style = ${style}`)
      out.lines.push(`plot(${args.join(', ')})`)
      return out
    }
    if (part.kind === 'hlines') {
      if (check) return out
      const p = part.plot
      const levels = Array.isArray(p.levels) ? p.levels : []
      if (!levels.length || !levels.every((x) => Number.isFinite(x))) refuse('the levels', `of ${part.label} are not numbers`)
      const colour = colourField(p.color, cx, part.label)
      const width = widthField(p.width, cx)
      const style = HLINE_STYLE[p.lineStyle || 'solid']
      if (!style) refuse(`line style ${JSON.stringify(p.lineStyle)}`, `of ${part.label} has no Pine line style`)
      for (const lv of levels) {
        const args = [floatLit(lv), strLit(`${p.label || p.key} ${lv}`)]
        if (colour) args.push(`color = ${colour}`)
        args.push(`linestyle = ${style}`)
        if (width) args.push(`linewidth = ${width}`)
        out.lines.push(`hline(${args.join(', ')})`)
      }
      return out
    }
    if (part.kind === 'paint') {
      const pt = part.paint
      if (!isObj(pt)) refuse('the paint', 'is not a paint')
      for (const k of Object.keys(pt)) if (!PAINT_KEYS.has(k)) refuse(`\`${k}\``, `of ${part.label} is a paint field this export does not translate`)
      if (pt.kind !== 'bgcolor' && pt.kind !== 'barcolor') refuse(`paint kind ${JSON.stringify(pt.kind)}`, `of ${part.label} has no exact Pine form here`)
      if (typeof pt.colorMode !== 'string') refuse('the paint', `${part.label} has no colour rule`)
      const colour = columnColour(pt, null, cx, part.label, true)
      if (check) return out
      out.lines.push(`${pt.kind}(${colour}, title = ${strLit(pt.title || pt.kind)})`)
      return out
    }
    return out
  }

  // pass 1: which parts translate
  const failed = new Map()
  for (const part of parts) {
    const cx = makeCx()
    try { emitPart(part, cx, partial) } catch (e) {
      if (!(e instanceof NodeRefusal)) throw e
      failed.set(part.id, { part: part.label, node: e.node, why: e.why })
    }
  }
  for (const r of failed.values()) refusals.push(r)
  if (refusals.length && !partial) return { ok: false, refusals, sentence: sentenceOf(refusals) }
  const kept = parts.filter((p) => !failed.has(p.id))
  const drawn = kept.filter((p) => p.kind === 'paint' || (p.kind === 'plot' && (check || p.plot.hidden !== true)))
  if (!drawn.length) {
    const all = refusals.length ? refusals : [{ part: 'the indicator', node: 'every part', why: 'draws nothing that this export can write' }]
    return { ok: false, refusals: all, sentence: sentenceOf(all) }
  }

  // pass 2: the script
  const cx = makeCx()
  const presentation = []
  const dropped = refusals.map((r) => ({ part: r.part, why: `${r.node} ${r.why}` }))
  for (const part of kept) {
    const o = emitPart(part, cx, partial)
    presentation.push(...o.lines)
    dropped.push(...o.dropped)
  }

  const notes = []
  if (!check) {
    if (isObj(placement.pane) && placement.pane.height !== undefined) notes.push('The pane height is TradingView\'s own.')
    if (plots.some((p) => p.style === 'markers' && isObj(p.marker) && p.marker.size !== undefined)) notes.push('Marker sizes are the nearest Pine size.')
    if (plots.some((p) => p.style !== 'hlines' && p.lineStyle !== undefined && p.lineStyle !== 'solid')) notes.push('Plot lines are drawn solid.')
    if (plots.some((p) => isObj(p.legend))) notes.push('Legend decimals are TradingView\'s own.')
  }
  const fixed = settings.fixed

  const meta = isObj(def.meta) ? def.meta : {}
  const name = typeof meta.name === 'string' && meta.name.trim() ? meta.name.trim() : 'UCT indicator'
  const head = [
    '//@version=6',
    `// ${name.replace(/—|–/g, '-')}: exported from UCT Intelligence (Pine export v${PINE_EXPORT_VERSION}).`,
    '// Every value follows UCT\'s formula rules exactly (the uct_ functions below state them in Pine).',
    '// UCT checks an export against its own Pine engine before offering it. It has not been compared with TradingView.',
    '// Where a denominator is exactly zero, Pine has no value; UCT\'s chart draws no value there either.',
  ]
  if (dropped.length) {
    head.push('// PARTIAL EXPORT. Left out:')
    for (const d of dropped) head.push(`//   - ${d.part}: ${d.why}`)
  }
  if (fixed.length) head.push(`// Kept as fixed numbers (not settings here): ${fixed.join('; ')}.`)
  for (const n of notes) head.push(`// ${n}`)

  const shortName = typeof meta.shortName === 'string' && meta.shortName.trim() ? `, shorttitle = ${strLit(meta.shortName.trim())}` : ''
  const body = [...head, `indicator(${strLit(name)}${shortName}, overlay = ${placement.target === 'price' ? 'true' : 'false'})`, '']
  const settingLines = settings.list.filter((e) => cx.usedSettings.has(e.name)).map(settingLine)
  const inputLines = []
  for (const [key, v] of numberInputs) {
    if (!cx.usedNumberInputs.has(key)) continue
    const i = inputsByKey.get(key)
    inputLines.push(i.type === 'int' && Number.isInteger(i.default)
      ? `${v} = input.int(${intLit(i.default)}, ${strLit(i.label || key)})`
      : `${v} = input.float(${floatLit(i.default)}, ${strLit(i.label || key)})`)
  }
  for (const key of cx.usedColourInputs) {
    const i = inputsByKey.get(key)
    inputLines.push(`in_${key} = input.color(${colourLit(parseColour(i.default))}, ${strLit(i.label || key)})`)
  }
  for (const key of cx.usedWidthInputs) {
    const i = inputsByKey.get(key)
    const lo = Number.isInteger(i.min) ? i.min : 1
    const hi = Number.isInteger(i.max) ? `, maxval = ${i.max}` : ''
    inputLines.push(`in_${key} = input.int(${intLit(i.default)}, ${strLit(i.label || key)}, minval = ${lo}${hi})`)
  }
  if (settingLines.length || inputLines.length) body.push(...settingLines, ...inputLines, '')
  const helperNames = Object.keys(HELPERS).filter((h) => cx.helpers.has(h))
  if (helperNames.length) body.push(...helperNames.map((h) => HELPERS[h]), '')
  if (cx.functions.length) body.push(...cx.functions, '')
  body.push(...cx.main.lines, '', ...presentation, '')
  const columns = plots.map((p) => p.key).filter((k) => cx.columns.has(k))
  return { ok: true, script: body.join(LF), dropped, fixed, notes, columns }
}
