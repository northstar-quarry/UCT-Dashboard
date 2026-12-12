// app/src/components/chart/engine/runtime/taintColumns.js
//
// ─── ⭐⭐ START-TAINT, PART 3 — EACH COLUMN'S TAG, BAR BY BAR ───────────────────────────────────────────────────────
//
// `docs/pine/START-TAINT.md`. A column is a tree the columnar lane evaluated over the bars before the run; its value on a bar
// may be the same for every earlier first bar (C), or not (T). Part 2 gave a column ONE tag; here each bar has its own: a
// 20-bar average is T on its first 19 bars and C after, a value counted from an event is C from the first event that is.
//
// ⛔ FAIL CLOSED. A node no rule names is T on every bar (every recurrence: an average that decays never forgets, ruling 1).
// ⛔ A window is C only over a full window of C bars that all hold a number: some windows reach past holes, and how far is not
// asked here.
import { BAR_INDEX_LEAVES } from '../ast/barIndexShift.js'
import { tAdd, tSub, tCmp } from './taintTags.js'

const C = 0
const O = 1
const T = 2

/** The bar's own prices, and the clock of the bar itself (or of the chart's newest): no bar before it is read. */
const OWN = new Set(['open', 'high', 'low', 'close', 'volume',
  'time', 'year', 'month', 'dayofmonth', 'dayofweek', 'hour', 'minute', 'timeclose', 'dayclosetime', 'regularhours',
  'isintraday', 'isdaily', 'isweekly', 'ismonthly', 'periodseconds', 'islast', 'lastbartime', 'lastbaryear', 'lastbarmonth',
  'lastbardayofmonth', 'lastbarhour', 'lastbarminute', 'isrealtime', 'isconfirmed', 'ishistory', 'islastconfirmedhistory', 'isnew'])
/** Read against the bars of the same day before this one: not known on the day the chart starts in. */
const DAY = new Set(['sessionfirst', 'dayopentime', 'weekfirst', 'monthfirst', 'regularfirst'])
/** Each starts again every day, over arguments of the bar itself: known from the second day on. */
const DAY_CALLS = new Set(['vwap', 'vwapOf', 'sessionOpen', 'sessionHigh', 'sessionLow', 'openingRangeHigh', 'openingRangeLow'])
const POINTWISE = new Set(['tieNewest', 'boolNaWithheld', 'abs', 'acos', 'asin', 'atan', 'ceil', 'cos', 'exp', 'floor', 'idiv', 'ln', 'log10', 'max', 'min', 'mod',
  'na', 'nz', 'pow', 'round', 'sign', 'sin', 'sinh', 'sqrt', 'tan'])
const OPS = new Set(['+', '-', '*', '/', '>', '<', '>=', '<=', '==', '!=', '&&', '||', 'u-', '!', '?:'])
const COMPARES = new Set(['>', '<', '>=', '<=', '==', '!='])
/** A function of its last bars and nothing else (`closedTable.json`'s literal lookbacks; no smoother is here). */
const WINDOWS = new Set(['alma', 'aroonDown', 'aroonUp', 'bbw', 'bop', 'cci', 'change', 'dev', 'donchianLower', 'donchianMiddle',
  'donchianUpper', 'highest', 'highestbars', 'lowest', 'lowestbars', 'median', 'percentileLinearInterpolation',
  'percentileNearestRank', 'percentrank', 'pivothigh', 'pivotlow', 'sma', 'stdev', 'sum', 'williamsR', 'wma', 'crossOver',
  'crossUnder'])
/** Counted from the last time a condition held. */
const SINCE = new Set(['cumSince', 'cummaxSince', 'cumminSince'])

/**
 * The tags of one column, a byte a bar.
 * @param {object} tree the folded tree the column was evaluated from
 * @param {{n: number, days: ArrayLike<*>, valuesOf: (node) => ArrayLike<number>, lookbackOf: (node) => number}} env
 *   `days[i]` names bar i's day; `valuesOf` answers a subtree's column over the same bars; `lookbackOf` its bars of history
 */
export function columnTagBars(tree, env) {
  const { n, days, valuesOf, lookbackOf } = env
  const memo = new Map()
  const all = (t) => new Uint8Array(n).fill(t)
  let secondDay = 0
  while (secondDay < n && days[secondDay] === days[0]) secondDay += 1
  const fromSecondDay = () => { const out = all(C); out.fill(T, 0, secondDay); return out }
  const join = (parts) => {
    const out = all(C)
    for (const p of parts) for (let i = 0; i < n; i += 1) if (p[i] !== C) out[i] = T
    return out
  }
  const literal = (a) => !!a && a.type === 'num' && Number.isFinite(a.value)
  const of = (node) => {
    if (!node || typeof node !== 'object') return all(T)
    if (memo.has(node)) return memo.get(node)
    memo.set(node, all(T))                     // (a cycle, which no tree has, would answer T)
    const out = tagsOf(node)
    memo.set(node, out)
    return out
  }
  const tagsOf = (node) => {
    const args = Array.isArray(node.args) ? node.args : []
    if (node.type === 'num') return all(C)
    if (node.type === 'series') {
      if (BAR_INDEX_LEAVES.includes(node.name)) return all(O)
      if (OWN.has(node.name)) return all(C)
      if (DAY.has(node.name)) return fromSecondDay()
      if (node.name === 'isfirst') { const out = all(C); out[0] = T; return out }
      return all(T)
    }
    if (node.type === 'offset') {
      const k = node.value
      if (!Number.isInteger(k) || k < 0 || args.length !== 1) return all(T)
      const a = of(args[0])
      const out = all(T)
      for (let i = k; i < n; i += 1) out[i] = a[i - k]
      return out
    }
    // `bar_index` counts from a bar an earlier start would not have counted from: a difference of two such counts, or a
    // comparison of them, does not depend on it (`taintTags.js`, the O rules)
    if (node.type === 'op' && args.length === 2 && (node.name === '+' || node.name === '-' || COMPARES.has(node.name))) {
      const [a, b] = args.map(of)
      const rule = node.name === '+' ? tAdd : node.name === '-' ? tSub : tCmp
      const out = all(T)
      for (let i = 0; i < n; i += 1) out[i] = rule(a[i], b[i])
      return out
    }
    if (node.type === 'op') return OPS.has(node.name) ? join(args.map(of)) : all(T)
    if (node.type !== 'call') return all(T)
    if (POINTWISE.has(node.name)) return join(args.map(of))
    if (DAY_CALLS.has(node.name)) {
      const day = fromSecondDay()
      return args.every((a) => of(a).every((t) => t === C)) ? day : all(T)
    }
    if (WINDOWS.has(node.name)) {
      // its own window, whatever its arguments read (each of those has its own marks)
      const back = lookbackOf({ ...node, args: args.map((a) => (literal(a) ? a : { type: 'series', name: 'close' })) })
      if (!Number.isInteger(back) || back < 0) return all(T)
      const parts = args.filter((a) => !literal(a)).map((a) => [of(a), valuesOf(a)])
      const out = all(T)
      let run = 0                              // consecutive bars, ending here, on which every argument is a known number
      for (let i = 0; i < n; i += 1) {
        run = parts.every(([t, v]) => t[i] === C && Number.isFinite(typeof v === 'number' ? v : v[i])) ? run + 1 : 0
        if (run > back) out[i] = C
      }
      // a pivot reads the bars after it too (its `right`): each a known number, or past the newest bar, which no start moves
      if (node.name === 'pivothigh' || node.name === 'pivotlow') {
        const right = literal(args[2]) ? args[2].value : n
        let hole = n + right
        for (let i = n - 1; i >= 0; i -= 1) {
          if (!parts.every(([t, v]) => t[i] === C && Number.isFinite(typeof v === 'number' ? v : v[i]))) hole = i
          if (hole <= i + right && hole < n) out[i] = T
        }
      }
      return out
    }
    if (SINCE.has(node.name) && args.length === 2) {
      const [src, cond] = args.map(of)
      const when = valuesOf(args[1])
      const out = all(T)
      let known = false
      for (let i = 0; i < n; i += 1) {
        if (cond[i] !== C) known = false
        else if (Number.isFinite(when[i]) && when[i] !== 0) known = true
        if (src[i] !== C) known = false
        if (known) out[i] = C
      }
      return out
    }
    if (node.name === 'valuewhenOccurrence' && args.length === 3 && literal(args[2])) {
      const [cond, src] = args.map(of)
      const when = valuesOf(args[0])
      const out = all(T)
      let events = []                          // the marks of the values kept, newest last; emptied where an event may be missed
      const back = args[2].value
      for (let i = 0; i < n; i += 1) {
        if (cond[i] !== C) events = []
        else if (Number.isFinite(when[i]) && when[i] !== 0) { events.push(src[i]); if (events.length > back + 1) events.shift() }
        if (events.length === back + 1) out[i] = events[0]
      }
      return out
    }
    return all(T)
  }
  return of(tree)
}
