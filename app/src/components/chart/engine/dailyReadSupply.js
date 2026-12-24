// app/src/components/chart/engine/dailyReadSupply.js
//
// ─── ⭐⭐ U-DAILY (e96, part A) — THE DAILY BARS A DAILY READ IS COMPUTED ON ─────────────────────────────────────
//
// A formula that reads `tf(x, 'D')` on a chart below a day computes `x` on the symbol's DAILY bars and shows, on each
// chart bar, THE LAST FINISHED DAY (`ast/interpret.js::interpretDailyReads`). This module is the chart's half:
//   · which (frame, symbol) windows such a document needs (`dailyReadNeeds`, asked by `useCalcFrames`): the chart
//     symbol's own daily bars, and each other symbol a daily read's child names (`tf(sym('SPY', close), 'D')`);
//   · the supply handed to the interpreter (`dailyReadSupplyFor`, asked by the binder): those bars, whether the newest
//     one is proven finished, and `place`, which is the chart's own projection (`mtfProjection.projectFrameColumns`,
//     the ONE rule over which daily value a chart bar shows; a whole indicator calculated on daily bars is placed by
//     the same call). The interpreter imports none of this: it is handed `place`, so it stays pure.
// ⛔ NOT A SECOND BARS SYSTEM: the windows are `useCalcFrames`' (the `secondaryBars` cache, one fetch per symbol and
// frame for the whole chart), keyed by `frameKey('D', symbol)`.
// ⛔ PENDING IS NOT A REFUSAL: until the chart symbol's daily bars are in hand the document is not computable yet (the
// binder skips it, exactly as an instance calculated on daily bars waits for its frame); an OTHER symbol's daily bars
// not in hand are simply not handed, and the reads of them are withheld by name there.
// ⭐⭐ (train e96, U-DAILY x e95 2b; coordinator ruling 2026-11-23) THE DOCUMENT A BINDING DRAWS, NEVER AN UNPICKED KNOB
// ARM: every question here is asked of the document bound at the instance's inputs (`knobBind.js::boundDocument`, the
// same prune `astColumns.js` runs before `interpret` routes a tree to `interpretDailyReads`). A knob script whose daily
// read sits in an arm the member's setting does not pick needs no daily bars, waits for none and is never held pending
// for them; the arm it does pick is asked the same question the compute will answer. `inputs` omitted: the saved
// document (every arm), as before.

import { treeReadsDaily, dailyReadSymbols, monthReadSymbols, isBelowADay } from './ast/interpret'
import { projectFrameColumns, frameKey, frameBarsUsable } from './mtfProjection'
import { SOURCE_STATUS } from './secondaryBars'
import { boundDocument } from './knobBind'
import { bindConstsFor } from './ast/bind'
// ⭐⭐ E107 — UCT data reads inside a daily read, placed on the daily bars (`dataReadsOnDailyBars`)
import { formulaDataReadOf } from './ast/parse.js'
import { dataReadsOnDailyBars, dataFreshnessRecordOf, markDataFreshness, placeDataReadRows, scriptDataReadsOf } from './otherSymbols'
import { isMemberSeriesTicker, memberSeriesWords, MEMBER_SERIES_FAMILY } from './memberSeries.js'
// ⭐⭐ (2026-12-01) a JavaScript indicator's declared reads are the formula lane's trees (`jsLane/scriptReads.js`)
import { scriptReadTrees, scriptReadsOf, scriptDocumentAt } from './jsLane/scriptReads.js'
import { portReadsOf } from './jsLane/deepvueReads.js'

/** The document as the binding at `inputs` draws it (its knob arms pruned; a knob test reads inputs only), or the saved
 *  document when no inputs are given. */
function boundAt(def, inputs) {
  if (inputs === undefined || inputs === null) return def
  // (2026-12-22) a ported Deepvue program's symbol setting may name market breadth, whose daily bars are then needed here
  if (portReadsOf(def)) return scriptDocumentAt(def, inputs)
  return boundDocument(def, bindConstsFor({ inputs }))
}

/** Every tree a stored formula document holds: its one tree, or its per-plot trees. ⭐⭐ (2026-12-01) A JavaScript
 *  indicator holds none of its own; its declared reads ARE formula trees (`scriptReadTrees`: `tf(close, 'D')`,
 *  `tf(sym('SPY', close), 'D')`), so `bar.tf('D')` on a chart below a day is supplied the symbol's daily bars by exactly
 *  this module, and shows the last FINISHED day, never today's forming one. */
/** `tf(sym(<id>, close), 'D')`: a script's data read as the formula lane's daily read (E1). */
export function dailyDataTree(id) {
  return { type: 'tf', value: 'D', args: [{ type: 'sym', value: id, args: [{ type: 'series', name: 'close' }] }] }
}

const OWN_DAILY_TREE = Object.freeze({ type: 'tf', value: 'D', args: [{ type: 'series', name: 'close' }] })

function treesOf(def) {
  const c = def && def.compute
  if (!c || typeof c !== 'object') return []
  // ⭐⭐ (2026-12-04, capability matrix A1936 / A2679) and its declared UCT data reads (`bar.data(id)`), each read INSIDE
  // a daily read below a day (E1, as a formula's must be: `scriptColumns.js::dataReadDefinition`), so their DAILY bars
  // are fetched and placed here. Asked only below a day (`dailyReadNeeds` / `dailyReadSupplyFor` callers).
  // ⭐⭐ (2026-12-20) and a WEEKLY or MONTHLY read below a day is computed on the symbol's DAILY bars too (the official
  // closes, every week the daily bars hold: `scriptColumns.js::weeksOnDays`), never on weeks resampled from the chart's
  // own intraday bars, so a script declaring W or M fetches the daily bars as a daily read does
  if (c.kind === 'script') {
    const tfs = scriptReadsOf(def).timeframes
    const htf = tfs.includes('W') || tfs.includes('M') ? [OWN_DAILY_TREE] : []
    return [...scriptReadTrees(def), ...scriptDataReadsOf(def).map(dailyDataTree), ...htf]
  }
  const out = []
  if (c.ast && typeof c.ast === 'object') out.push(c.ast)
  if (c.trees && typeof c.trees === 'object') for (const k of Object.keys(c.trees)) out.push(c.trees[k])
  return out
}

/** Does this document, as the binding at `inputs` draws it, read a daily value (`tf` of D) in any of its trees? */
export function defReadsDaily(def, inputs) {
  return treesOf(boundAt(def, inputs)).some((t) => treeReadsDaily(t))
}

/** The symbols whose DAILY bars this document's daily reads need on `sym`'s chart, as the binding at `inputs` draws it:
 *  the chart symbol first, then every other symbol a daily read's child names. `[]` when it reads none. */
export function dailyReadNeeds(def, sym, inputs) {
  const bound = boundAt(def, inputs)
  if (!sym || !defReadsDaily(bound)) return []
  const out = [String(sym).toUpperCase()]
  for (const t of treesOf(bound)) {
    for (const s of dailyReadSymbols(t)) if (!out.includes(s) && !isPlacedDataRead(s)) out.push(s)
  }
  return out
}

/** ⭐⭐ E107 — a UCT data read placed from its own door (financial, corporate events, `USI:` breadth), never a bars fetch:
 *  on the daily frame it is placed by the daily chart's own decision (`otherSymbols.js::dataReadsOnDailyBars`). */
function isPlacedDataRead(t) {
  // (⭐⭐ 2026-11-30: a read of another symbol too, `EV-FRA-D0@NVDA`: placed from that symbol's door, never a bars fetch)
  const r = formulaDataReadOf(t)
  return !!r && r.venue !== 'bars'
}

/** ⭐⭐ E1 (2026-12-02) — A UCT DATA SERIES READ INSIDE A DAILY READ CARRIES ITS FEED'S FRESHNESS, exactly as on a daily
 *  chart (`otherSymbols.js::resolveFormulaSymbols`, H10): a `bars`-venue read (VIX and the Market Indicators, UCT breadth,
 *  FRED) or a member's own series (`MY:`) is marked with `dataFreshnessRecordOf`, so a day past the one its next value
 *  was due is withheld and named `data:late`, never the last value carried as if current. Any other symbol: its bars. */
function freshDailySeries(ticker, entry, own, sym) {
  const member = isMemberSeriesTicker(ticker)
  const read = member ? { family: MEMBER_SERIES_FAMILY, words: memberSeriesWords(ticker, entry && entry.freshness), venue: 'bars' }
    : formulaDataReadOf(ticker)
  const fresh = read && read.venue === 'bars' ? dataFreshnessRecordOf(ticker, entry, read) : null
  // ⭐⭐ (2026-12-01, lane D1) a read keyed another way than the daily bars it is read on (an index's UTC-midnight rows, a
  // Bitcoin UTC day) is placed on THOSE daily bars first (`otherSymbols.js::placeDataReadRows`); not placeable: not handed
  const rows = read && read.placement
    ? placeDataReadRows(entry.bars, read.placement, { chartBars: own && own.bars, symbol: sym }, read) : entry.bars
  if (rows === null) return null
  return fresh ? markDataFreshness(rows, fresh) : rows
}

/** ⭐⭐ E107 — the data reads this document's daily reads name, as the binding at `inputs` draws it. */
export function dailyDataReads(def, inputs) {
  const bound = boundAt(def, inputs)
  const out = new Set()
  for (const t of treesOf(bound)) for (const s of dailyReadSymbols(t)) if (isPlacedDataRead(s)) out.add(s)
  return [...out].sort()
}

let _serial = 1
const _serials = new WeakMap()
const serialOf = (bars) => {
  if (!bars || typeof bars !== 'object') return 0
  let s = _serials.get(bars)
  if (!s) { s = _serial++; _serials.set(bars, s) }
  return s
}

const usableEntry = (entry) => !!entry && entry.status === SOURCE_STATUS.AVAILABLE && Array.isArray(entry.bars)
  && entry.bars.length > 0 && frameBarsUsable(entry.bars, 'D')

/** ⭐⭐ (2026-12-13, set d multi_timeframe-D007) `bar.intrabars('D')` ON A WEEKLY OR MONTHLY CHART: a JavaScript indicator
 *  declaring the timeframe 'D' there reads the days INSIDE each bar, so it needs the chart symbol's daily bars (fetched
 *  by `useCalcFrames` on the same window ladder, `frameKey('D', sym)`). `[]` for any other document or chart. */
export function scriptIntrabarNeeds(def, sym, chartTf, inputs) {
  if (!sym || (chartTf !== 'W' && chartTf !== 'M')) return []
  const c = def && def.compute
  const own = String(sym).toUpperCase()
  if (c && c.kind !== 'script') {
    // (2026-12-22) a formula's `tf(x, 'M')` is the calendar month on a weekly chart too (`interpret.js::interpretMonthsOnDays`)
    const whos = chartTf === 'W' ? [...new Set(treesOf(boundAt(def, inputs)).flatMap(monthReadSymbols))].sort() : []
    return whos.length ? [...new Set([own, ...whos.filter((s) => s && !isPlacedDataRead(s))])] : []
  }
  if (!c || !Array.isArray(c.timeframes)) return []
  // ⭐⭐ (2026-12-22, set x X051) A MONTHLY READ ON A WEEKLY CHART is computed on days too (`scriptColumns.js::monthsOnDays`): a
  // week does not end when its month does. The other symbols a script declares are read by month the same way, so theirs too
  if (chartTf === 'W' && c.timeframes.some((t) => String(t).trim().toUpperCase() === 'M')) {
    const others = scriptReadsOf(scriptDocumentAt(def, inputs || {})).symbols.filter((s) => !isPlacedDataRead(s))
    return [...new Set([own, ...others])]
  }
  return c.timeframes.some((t) => String(t).trim().toUpperCase() === 'D') ? [own] : []
}

/** The daily bars `bar.intrabars('D')` reads on this chart: `{bars, sig}`, `{pending: true}` while they load, or null when
 *  the document reads none here. Bars the store does not hold (no data, an error, denied) are handed as none: each bar
 *  then reads an empty list, never a wait that does not end. */
export function scriptIntrabarSupplyFor(def, frames, sym, chartTf, inputs) {
  const needs = scriptIntrabarNeeds(def, sym, chartTf, inputs)
  if (!needs.length) return null
  const entryOf = (s) => (frames && typeof frames.get === 'function' ? frames.get(frameKey('D', s)) : null)
  const waits = (e) => !usableEntry(e) && (!e || e.status === SOURCE_STATUS.LOADING || e.status === SOURCE_STATUS.AVAILABLE)
  if (needs.some((s) => waits(entryOf(s)))) return { pending: true }
  const own = entryOf(needs[0])
  // (2026-12-22) `symbols`: the days of each other symbol a monthly read on a weekly chart names, where they are held
  // (the chart's own symbol, read by its name, is its own days)
  const symbols = usableEntry(own) ? { [needs[0]]: own.bars } : {}
  for (const s of needs.slice(1)) {
    const e = entryOf(s)
    const rows = usableEntry(e) ? freshDailySeries(s, e, usableEntry(own) ? own : e, sym) : null
    if (rows) symbols[s] = rows
  }
  return { bars: usableEntry(own) ? own.bars : [], ...(chartTf === 'W' ? { symbols } : {}),
    sig: needs.map((s) => `${s}#${usableEntry(entryOf(s)) ? serialOf(entryOf(s).bars) : `none:${entryOf(s).status}`}`).join(',') }
}

/**
 * The supply a daily read is computed with on this chart, or null when the document, as the binding at `inputs` draws
 * it, reads none (or the chart is not below a day, where the interpreter refuses the read by name).
 * @returns {null | {pending: true} | {frame: {bars, symbols, newestFinal, place, stale}, sig: string}}
 *   `frame.stale` turns true when the projection found the chart showing a day the daily bars do not know has finished
 *   (the binder asks for a refresh, as it does for a calculated frame).
 */
export function dailyReadSupplyFor(def, frames, sym, chartTf, inputs, dataCtx = null) {
  if (!isBelowADay(chartTf)) return null
  const needs = dailyReadNeeds(def, sym, inputs)
  if (!needs.length) return null
  const map = frames && typeof frames.get === 'function' ? frames : null
  const own = map ? map.get(frameKey('D', needs[0])) : null
  if (!usableEntry(own)) return { pending: true }
  const symbols = {}
  const parts = [`${needs[0]}#${serialOf(own.bars)}`]
  for (const s of needs.slice(1)) {
    const e = map.get(frameKey('D', s))
    const series = usableEntry(e) ? freshDailySeries(s, e, own, sym) : null
    if (series) { symbols[s] = series; parts.push(`${s}#${serialOf(e.bars)}`) }
  }
  // ⭐⭐ (2026-12-12, canary multi_timeframe-029) THE CHART'S OWN SYMBOL, NAMED: "compare with SPY" on a SPY chart reads SPY's daily
  // bars, which are the ones in hand. ⚰️ It was taken for already supplied (it heads `needs`), never handed, and drew nothing.
  if (treesOf(boundAt(def, inputs)).some((t) => [...dailyReadSymbols(t)].includes(needs[0]))) {
    const series = freshDailySeries(needs[0], own, own, sym)
    if (series) symbols[needs[0]] = series
  }
  // ⭐⭐ E107 — UCT data a daily read names (`tf(sym('EV-FED-T0', close), 'D')`), placed on these DAILY bars by the daily
  // chart's own decision (point in time, its masks unchanged); still gathering is a wait, as the daily bars are. A read
  // refused there is simply not handed, and the daily read withholds its bars by name.
  const data = dailyDataReads(def, inputs)
  if (data.length) {
    const placed = dataReadsOnDailyBars(def, data, dataCtx || {}, own.bars)
    if (placed.pending) return { pending: true }
    Object.assign(symbols, placed.symbols)
    parts.push(`data:${placed.sig}`)
  }
  const newestFinal = own.newestBarIsForming === false
  const frame = {
    bars: own.bars,
    symbols,
    newestFinal,
    stale: false,
    // ⭐⭐ (2026-12-20) `o.inside`: each chart bar shows the day it is inside (a Deepvue daily read, `scriptReads.js`)
    place(column, chartBars, tf, o) {
      const p = projectFrameColumns(own.bars, { v: column }, 'D', chartBars, tf, { newestFinal, inside: !!(o && o.inside === true) })
      if (p.stale) frame.stale = true
      return p.columns.v
    },
  }
  return { frame, sig: `${parts.join(',')}:${newestFinal ? 'f' : '?'}` }
}
