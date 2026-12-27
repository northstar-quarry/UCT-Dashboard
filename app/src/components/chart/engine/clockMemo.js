// app/src/components/chart/engine/clockMemo.js
//
// ⭐ PERF (Fred RS filled chart, C4, coordinator ruling 2026-11-19) — THE CLOCK, ONCE PER BARS.
//
// Every tree that reads a clock name computes all thirteen clock columns (`indicators.js::computeClock`) over its
// bars, so a run whose columns read the clock five times computed it five times (Fred RS's run half: ~39 ms a run on
// 11,520 5m bars, its `Intl` session maths included). `computeClock` reads the bars' `t` and count alone
// (`barOpenInstants`), the timeframe and the forming tri-state, so its columns are kept here per bars ARRAY and per
// those two, with the times they came from: a bars array whose times are not those any more is computed again. Each
// caller is handed its OWN copy, so nothing one caller does to a column can reach another's. Exact by construction.
//
// ⛔ OUTSIDE THE INTERPRETER, ON PURPOSE. `ast/interpret.js` is pure arithmetic (its AST rail, `interpret.test.js` "the
// interpreter is PURE": no globals, no state), so the memo is not in it: a caller hands `clockColumnsOf` in as
// `opts.clockOf`, and the interpreter calls it with ITS OWN bars, timeframe and tri-state (absent, it calls
// `computeClock` itself). A function and not a precomputed array, because the runtime lane's recorder replays a
// column's options over NEW bars (`runtime/runtimeColumns.js::columnsOver`): an array handed in would be the old
// bars' clock there, and this is asked for the bars it is handed.
import { computeClock, momentMsOf, CLOCK_NOW } from '../indicators.js'
import { isPairShaped } from '../../../lib/pairShape.js'

/** What a context or an options object says of the chart's clock beside `newestBarIsForming`, each only where it is said: its
 *  newest bar closed without its evening confirmation yet (`newestBarUnconfirmed: true`), and the moment the chart is
 *  computed (`momentMs`, Pine's `timenow`: `chartMoment.js`); and that its bars are a coin's, whose day begins at 00:00 UTC
 *  (`utcDay`: a formula's `vwap()` starts over where the shipped VWAP line does). Spread beside `newestBarIsForming` wherever that is handed on. */
export const clockFactsOf = (from) => {
  const momentMs = momentMsOf(from ? from.momentMs : null)
  return {
    ...(from && from.newestBarUnconfirmed === true ? { newestBarUnconfirmed: true } : {}),
    ...(momentMs !== null ? { momentMs } : {}),
    ...(from && (from.utcDay === true || isPairShaped(from.sym)) ? { utcDay: true } : {}),
  }
}

/** ⭐ DOES THIS DOCUMENT READ THE MOMENT AT ALL: its trees name a `now…` clock leaf, or its Pine (a run's, a run half's) spells
 *  `timenow`, or it links a library, whose text is not in the document. Read once per definition object, and only ever too wide:
 *  a document that does not read it is handed none (`ctxForMoment`), so what it computed is kept across bars that did not change. */
const _readsMoment = new WeakMap()
export function readsMoment(def) {
  if (!def || typeof def !== 'object') return false
  let known = _readsMoment.get(def)
  if (known === undefined) {
    const text = JSON.stringify(def) || ''
    known = text.includes('timenow') || CLOCK_NOW.some((leaf) => text.includes(`"${leaf}"`))
      || !!(def.meta && Array.isArray(def.meta.libraries) && def.meta.libraries.length)
    _readsMoment.set(def, known)
  }
  return known
}
/** `ctx` (a chart's context, or reader options), without its moment when `def` does not read one. */
export function ctxForMoment(def, ctx) {
  if (!ctx || ctx.momentMs === undefined || readsMoment(def)) return ctx
  const { momentMs: _momentMs, ...rest } = ctx
  return rest
}

const _clockMemo = new WeakMap()
let _clockMemoOff = false
/** Tests: compute the clock on every ask, as before (the identity rails compare both). */
export function __clockMemoOffForTests(off) { _clockMemoOff = !!off }
const copyClock = (cols) => {
  const out = {}
  for (const k of Object.keys(cols)) out[k] = cols[k].slice()
  return out
}
/** `computeClock(bars, tf, forming, opts)`, computed once per bars array, timeframe, tri-state, evening state
 *  (`opts.unconfirmed`) and moment (`opts.momentMs`), the two options a caller passes; a fresh copy each ask. */
export function clockColumnsOf(bars, tf, forming, opts) {
  const unconfirmed = !!opts && opts.unconfirmed === true
  const momentMs = momentMsOf(opts ? opts.momentMs : null)
  const clockOpts = unconfirmed || momentMs !== null
    ? { ...(unconfirmed ? { unconfirmed: true } : {}), ...(momentMs !== null ? { momentMs } : {}) } : undefined
  if (_clockMemoOff || !Array.isArray(bars)) return computeClock(bars, tf, forming, clockOpts)
  let byKey = _clockMemo.get(bars)
  if (!byKey) { byKey = new Map(); _clockMemo.set(bars, byKey) }
  const key = `${typeof tf}:${tf}|${typeof forming}:${forming}${unconfirmed ? '|unconfirmed' : ''}${momentMs !== null ? `|now${momentMs}` : ''}`
  const hit = byKey.get(key)
  if (hit && hit.ts.length === bars.length && hit.ts.every((t, i) => Object.is(t, bars[i] ? bars[i].t : undefined))) {
    return copyClock(hit.cols)
  }
  const cols = computeClock(bars, tf, forming, clockOpts)
  byKey.set(key, { ts: bars.map((b) => (b ? b.t : undefined)), cols: copyClock(cols) })
  return cols
}
