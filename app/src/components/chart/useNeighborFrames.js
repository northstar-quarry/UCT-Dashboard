// app/src/components/chart/useNeighborFrames.js
//
// ─── ⭐⭐ NEIGHBOR FRAMES: ONE CHART PREPARES THE ROWS AROUND ITS SYMBOL (2026-11-20) ─────────────────────
//
// After a chart paints a symbol that a linked list is centred on (`neighborFrames.publishScanNeighbors`),
// this asks the chart's own questions of the next rows' bars in idle time (±1 first, then ±2):
//
//   1. the bars the chart would hold for that row: the store's base snapshot, read as the chart reads it
//      (`legacyBars`), then its session filter (`chartDerived.sessionBarsOf`);
//   2. the per-bar arrays the chart derives from them (candles, closes, volume, its average, the HVC set),
//      through the SAME functions and the SAME signatures the chart's memos use (`recipes`, built by the
//      chart each render);
//   3. the indicator columns and their points (`binder.prepare`).
//
// Each answer is filed under the very array it was computed from (`neighborFrames.deriveFrom`, the
// binder's prepared store), so when the member arrives the chart's memos and its binder find them, or,
// if the row changed meanwhile, compute exactly as before. Nothing here writes to the chart or makes a
// request. ⚠️ It does touch the bar store's bookkeeping: reading a row's base snapshot marks it used (the
// registry's LRU), and while a row is watched for new bars (`registry.subscribe`, a listener without a life
// cycle: no hydrate, no request) the registry will not evict it (the list's hold pins those rows anyway).
// A server-lane compute notes its ask (see `binder.prepare`).
//
// ⛔ Off unless `neighborFramesOn()`, the chart reads the bar store (`BARSTORE`) and the browser has a real idle
// signal (`idleSupported`); otherwise the hook returns before touching anything (the store is never created).

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { getBarStore } from '../../data/barStore/index'
import { BARSTORE } from './barStoreSwitch'
import { legacyBars, newestBarIsFormingOf } from '../../data/barStore/adapter'
import { STATUS } from '../../data/barStore/types'
import { chartKeyFor } from './useBarSnapshotBars'
import { sessionBarsOf, ohlcBaseOf, closeDataOf, volDataOf, volMaDataOf, computeHVC, highestVolumeBar, volExtremesFromHve } from './chartDerived'
import { foldOffGridBars } from './offGridBars'
import { toHeikinAshi } from './indicators'
import { deriveCustomTf, customSpecOf } from './customTfRows'
import { sessionTail, hvcTail, hveTail } from './tailDerive'
import {
  neighborFramesOn, scanNeighborsFor, typedNextFor, subscribeScanNeighbors, scheduleIdle, cancelIdleFor,
  deriveFrom, deriveRows, hasDerived, identitySig, stableSig, chartTimesFor, nfCount, idleSupported, linkDerivedSource,
  holdRow, releaseRows,
} from './neighborFrames'
import { habitualTfs } from './tfHabit'
import { TF_ORDER } from './keyboardShortcuts'
import { lwcSafeData } from './renderPlan'

/** The statuses a chart paints its snapshot as it stands (useBarSnapshotBars `PAINTS`). */
const PAINTS = new Set([STATUS.CONTEXT, STATUS.CURRENT, STATUS.UPDATING])
/** The rows prepared at all: ahead 1, behind 1, ahead 2 (the order `publishScanNeighbors` keeps). A row two
 *  BEHIND is not: a reversal is one row, and every prepared row is megabytes held (`binder.PREPARED_BARS_MAX`). */
export const PREPARE_RANKS = 3
/** The rows whose POINTS are made too (the nearest: points are the largest thing prepared). */
export const POINTS_RANKS = 2
/** A neighbour row whose bars change is prepared again this long after the last change. */
export const REPREPARE_MS = 120
/** ...and a TYPED next symbol's this long after: Enter is a few keystrokes' time away, and a linked chart's rows land after
 *  the name is told (the named pane's own copy is what names it). */
export const TYPED_LANDED_MS = 8
/** (lane C, PR 1.5) The chart's OWN symbol at the member's habitual next timeframes (tfHabit.js): this many of them are
 *  prepared after the neighbour rows, so a timeframe press finds its derived arrays filed. */
export const HABIT_TF_RANKS = 2
/** A habitual timeframe whose bars are not in the store yet (the chart's dwell warm is still asking) is looked for again
 *  this long later, up to HABIT_RETRIES times. */
export const HABIT_RETRY_MS = 1500
export const HABIT_RETRIES = 4

/** The empty HVC set every flag-on chart shares (a fresh `new Set()` per memo would name nothing). */
export const EMPTY_HVC = Object.freeze(new Set())

/**
 * The derived arrays of one bars array, through the chart's own recipes. ONE implementation for the chart
 * (StockChart's memos call these) and the preparer, so the two can never derive differently.
 */
// (deriveSession / deriveDisplay file what they make under the row it came from: neighborFrames.linkDerivedSource)
// ⭐ (2026-12-12) A TICK RE-DERIVES ONLY THE NEWEST ROWS (tailDerive.js): the session rows, the 52-week volume highs and
// the highest-volume bar of a series' new array build on the series' last derivation, kept under its OLDEST row (the same
// object across a tick's new array; history joined in front, or rewritten, has another, and starts over) and its recipe.
// ⛔ ROWS ARE NEVER MUTATED (data/barStore/reducer.js freezeBar): a row that is the same object is the same values.
const _tailLast = new WeakMap()   // the series' oldest row -> Map(`${name}|${sig}` -> { src, out, note })
function _tailMemo(src, name, sig) {
  const head = Array.isArray(src) ? src[0] : null
  if (!head || typeof head !== 'object') return { get: () => null, set: () => {} }
  const k = `${name}|${sig}`
  return {
    get: () => _tailLast.get(head)?.get(k) || null,
    set: (v) => { let m = _tailLast.get(head); if (!m) { m = new Map(); _tailLast.set(head, m) } m.set(k, v) },
  }
}
const _rthAll = (rows, out) => out === rows
/** Are `a` and `b` the same rows in the same order, each the same OBJECT (the tail paths read a row's identity)? */
function _sameSessionRows(a, b) {
  if (a === b) return true
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || !a.length) return false
  for (let i = a.length - 1; i >= 0; i--) if (a[i] !== b[i]) return false
  return true
}
// ⚡ (2026-12-21) THE SAME SESSION ROWS ARE THE SAME ARRAY. A series' rows can change where a view draws none: the server's
// answer over a regular-session device copy adds the pre-market and after-hours rows of a key both sessions share, which
// a regular-hours chart filters out again. The filter's output is then, row for row, the output this recipe last made
// that starts at the same row (the same OBJECTS: data/barStore/adapter.js SAME ROWS keeps a drawn row's object across
// the answer). Handed back as that ARRAY, nothing filed under it is derived again and the chart's update pass has
// nothing to do; before, every per-bar array and the chart's pass ran again to draw the same candles.
// Kept under the output's FIRST row (rows are never mutated, so the same object is the same values), per recipe, weakly:
// an output no chart and no cache holds is collected as before. Only where the filter made an array of its own
// (`full !== bars`): rows handed back are the caller's array, and a new rows array there is a change this view draws.
const _WeakRefS = typeof globalThis !== 'undefined' ? globalThis.WeakRef : undefined
const _sessionLast = new WeakMap()   // a session output's first row -> Map(recipe sig -> weak handle on that output)
const _sessionStats = { kept: 0 }
/** Session outputs handed back for new rows that drew the same (diagnostics, rails). */
export function sessionKeptStats() { return { ..._sessionStats } }
function _noteSession(out, sig) {
  const head = Array.isArray(out) ? out[0] : null
  if (!head || typeof head !== 'object') return
  let m = _sessionLast.get(head)
  if (!m) { m = new Map(); _sessionLast.set(head, m) }
  m.set(sig, _WeakRefS ? new _WeakRefS(out) : { deref: () => out })
}
function _sessionSameAs(full, sig) {
  const head = Array.isArray(full) ? full[0] : null
  if (!head || typeof head !== 'object') return null
  const was = _sessionLast.get(head)?.get(sig)?.deref() ?? null
  return was && was !== full && _sameSessionRows(was, full) ? was : null
}
/** The session rows of `bars` (an intraday-like series) by this recipe: from the tail, or the full filter; `same`: the
 *  full filter's output was an array this recipe made before, handed back. */
function _sessionOf(bars, r) {
  const p = r.session.p
  const memo = _tailMemo(bars, 'session', r.session.sig)
  const last = memo.get()
  const tail = last ? sessionTail(last.src, last.out, last.note, bars, p) : null
  if (tail) { memo.set({ src: bars, out: tail.out, note: tail.note }); _noteSession(tail.out, r.session.sig); return { out: tail.out, same: false } }
  const full = sessionBarsOf(bars, p)
  // what the full derivation did: handed the rows back from its fold (no off-grid row), and from its filter
  const folded = p.isIntraday ? foldOffGridBars(bars, p.tf, { showExtended: p.showExtended }) : bars
  const note = { fold: folded === bars, rth: p.showExtended ? true : _rthAll(folded, full) }
  // (THE SAME SESSION ROWS ARE THE SAME ARRAY, above)
  const same = full !== bars ? _sessionSameAs(full, r.session.sig) : null
  if (same) _sessionStats.kept += 1
  const kept = same || full
  memo.set({ src: bars, out: kept, note })
  _noteSession(kept, r.session.sig)
  return { out: kept, same: !!same }
}
export function deriveSession(bars, r) {
  const p = r.session.p
  const sig = r.session.sig
  if (!p || !p.intradayLike || !Array.isArray(bars)) {
    const plain = deriveFrom(bars, 'session', sig, () => sessionBarsOf(bars, p))
    linkDerivedSource(plain, bars)
    return plain
  }
  // ⛔ DECIDED BEFORE IT IS FILED: rows whose session rows are an array already held are that array's ROW (the same
  // series, a later answer), so they are filed under it (linkDerivedSource), never as a row of their own. Filed first,
  // they were a second row for one chart: the row bound and the budget (neighborFrames SOURCES_KEPT, holdRow) count
  // rows, the chart holds the row of the rows it shows, and the array that carries everything derived (the one handed
  // back) would have been the row nobody holds.
  let made = null
  if (!hasDerived(bars, 'session', sig)) {
    made = _sessionOf(bars, r)
    if (made.same) linkDerivedSource(bars, made.out)
  }
  const out = deriveFrom(bars, 'session', sig, () => (made || _sessionOf(bars, r)).out)
  linkDerivedSource(out, bars)
  return out
}
export function deriveDisplay(sessionApplied, r) {
  if (!(r.heikinAshi && sessionApplied?.length)) return sessionApplied
  const out = deriveFrom(sessionApplied, 'heikinAshi', '', () => toHeikinAshi(sessionApplied))
  linkDerivedSource(out, sessionApplied)
  return out
}
export function deriveHvc(filtered, r) {
  return r.hvcOn && filtered?.length > 20 ? deriveFrom(filtered, 'hvc', '', () => {
    const memo = _tailMemo(filtered, 'hvc', '')
    const last = memo.get()
    const out = (last && hvcTail(last.src, last.out, filtered)) || computeHVC(filtered)
    memo.set({ src: filtered, out })
    return out
  }) : EMPTY_HVC
}
export function deriveOhlcBase(display, r) {
  return deriveRows(display, 'ohlcBase', r.ohlc.sig, r.ohlc.sig, (priors) => ohlcBaseOf(display, r.ohlc.sunrise, r.adjustTime, chartTimesFor(display, r.adjustTime), priors))
}
export function deriveClose(display, r) {
  return deriveRows(display, 'close', r.close.sig, r.close.sig, (priors) => closeDataOf(display, r.close.p, r.adjustTime, chartTimesFor(display, r.adjustTime), priors))
}
export function deriveVol(sessionApplied, hvcSet, volExtremes, r) {
  const sig = `${r.vol.sig}|hvc${identitySig(hvcSet)}|vx${identitySig(volExtremes)}`
  // (lineage: the recipe without the HVC set's and the extremes' identity, a new object per array; each point's colour is
  // compared with the one THESE sets give it, chartDerived.volDataOf)
  return deriveRows(sessionApplied, 'vol', sig, r.vol.sig, (priors) => volDataOf(sessionApplied, r.vol.p, hvcSet, volExtremes, r.adjustTime, chartTimesFor(sessionApplied, r.adjustTime), priors))
}
/**
 * The chart's volume recipe (`p`: chartDerived.volDataOf's plain values; `at`: the adjustTime signature).
 * ⭐ (2026-11-23, next-row chart walks, item ii) PREPARED WHETHER OR NOT THE CHART MARKS THE HIGHEST-VOLUME BAR. It was
 * `on: !markVolumeExtremes`: the preparer could not know the chart's `volExtremes` (a fresh object per chart memo) and
 * the volume is filed under that object's identity, so a chart with the /charts look (pane/paneLook.js
 * `markVolumeExtremes: true`) built its volume at every press. The extremes are filed now too (`deriveVolExtremes`),
 * so the preparer and the arriving chart name the same object. (`markVolumeExtremes` stays a parameter: the call
 * sites read as before.)
 */
export function volRecipeOf(p, at, markVolumeExtremes) {   // eslint-disable-line no-unused-vars
  return { on: true, p, sig: `${stableSig(p)}|at${at}` }
}
/** The chart's highest-volume-ever recipe (`markVolumeExtremes`, and the year it is shown in). */
export function volExtremesRecipeOf(markVolumeExtremes, entryDate, exitDate) {
  const on = !!markVolumeExtremes
  const a = entryDate ?? null, b = exitDate ?? null
  return { on, entryDate: a, exitDate: b, sig: stableSig([a, b]) }
}
/** StockChart `volExtremes` (chartDerived.volExtremesOf), or null when the chart does not mark it: filed under the bars
 *  it was computed from, so the preparer's and the chart's are ONE object (the volume's signature names it). */
export function deriveVolExtremes(filtered, r) {
  if (!r.vx || !r.vx.on || !filtered?.length) return null
  return deriveFrom(filtered, 'volExtremes', r.vx.sig, () => {
    // the highest-volume bar (a series property) from the tail; the year bound applied as volExtremesOf applies it
    const memo = _tailMemo(filtered, 'hve', '')
    const last = memo.get()
    const t = last ? hveTail(last.src, last.out, filtered) : null
    if (!t) { const hve = highestVolumeBar(filtered); memo.set({ src: filtered, out: hve }); return volExtremesFromHve(hve, r.vx.entryDate, r.vx.exitDate) }
    memo.set({ src: filtered, out: t.hve })
    return volExtremesFromHve(t.hve, r.vx.entryDate, r.vx.exitDate)
  })
}
export function deriveVolMa(sessionApplied, r) {
  return deriveRows(sessionApplied, 'volMa', r.volMa.sig, r.volMa.sig, (priors) => volMaDataOf(sessionApplied, r.volMa.period, r.adjustTime, chartTimesFor(sessionApplied, r.adjustTime), priors))
}

/**
 * Is the chart on the PLAIN path, the one the preparer walks (`recipes.plain`)? No replay, override, framed range or
 * session candle, and the chain bars → session → applied is the chart's own (nothing between them the preparer does
 * not do). StockChart asks this every render; off it, the rows around the chart are not prepared.
 * ⭐ (2026-11-27) A CUSTOM TIMEFRAME IS PLAIN: its bars are the filed resample of its base rows (customTfRows), which
 * `prepareRow` asks for too, so its rows are prepared like a native chart's.
 */
export function neighborPlainOf({
  hasOverride, replayCutoff, exactDateRange, sessionCandleActive,
  sessionBars, filteredBars, sessionAppliedBars,
}) {
  return !hasOverride && !replayCutoff
    && !exactDateRange && !sessionCandleActive && filteredBars === sessionBars && sessionAppliedBars === filteredBars
}

/**
 * One row, prepared: a generator for the idle queue (each `yield` a pause point).
 * @param {string} sym   the row's symbol
 * @param {number} rank  0 = the next row ahead, 1 = the row behind, 2/3 = two away
 * @param {object} c     `{recipes, view, engineRef, owner}` read at run time (the chart's latest; `owner`: the chart,
 *                       which holds the row it prepares FIRST against the derived-bars budget, neighborFrames.holdRow)
 * @param {string|null} tfAt  (lane C, PR 1.5) prepare the row at THIS timeframe, not the chart's: the chart's own symbol at
 *                       a habitual next timeframe. Its arrays are filed under the bars they came from, so a chart that
 *                       arrives at that timeframe finds them, and one that does not never reads them.
 */
export function* prepareRow(sym, rank, c, tfAt = null) {
  const r = c.recipes()
  const v = c.view()
  if (!r || !v || !r.plain || !BARSTORE) return
  const tf = tfAt || v.tf
  const store = getBarStore()
  // (review of #2947, H2) at a date the member went to an intraday chart reads the window ending there (`viewWindow`);
  // (lane C) a habitual timeframe's window at that date is another question: not prepared from here
  if (tfAt && v.viewWindow) { nfCount('barsSkipped'); return }
  const key = chartKeyFor({ sym, resolvedTf: tf, showExtended: v.showExtended, replayCutoff: null, hasOverride: false, viewWindow: tfAt ? null : (v.viewWindow || null) })
  if (!key || !store.registry.has(key)) { nfCount('barsSkipped'); return }
  const snap = store.getBaseSnapshot(key)
  if (!snap || !PAINTS.has(snap.status)) { nfCount('barsSkipped'); return }
  const all = legacyBars(snap)
  if (!all || !all.length) { nfCount('barsSkipped'); return }
  // the row the next press lands on: its derived values stay until then, whatever the budget (neighborFrames.holdRow)
  if (rank === 0 && !tfAt && c.owner) holdRow(c.owner, 'next', all)
  yield
  // a custom timeframe's bars: its base rows resampled, the very array the chart's hook asks for (customTfRows)
  const spec = customSpecOf(tf, v.showExtended)
  const bars = spec ? deriveCustomTf(all, spec) : all
  if (!bars || !bars.length) { nfCount('barsSkipped'); return }
  if (spec) yield
  // (review of #2996, F3) at ANOTHER timeframe the chart's recipes (session, colours, volume) are this timeframe's, so the
  // derived arrays would be filed under signatures the arriving chart never asks: only the bars (the custom resample, the
  // one real cost) are prepared there
  if (tfAt) { nfCount('barsPrepared'); return }
  // the chart's own chain, in the chart's own order (StockChart: sessionBars → filteredBars → sessionAppliedBars → displayBars)
  const filtered = deriveSession(bars, r)
  if (!filtered || !filtered.length) return
  yield
  const display = deriveDisplay(filtered, r)
  if (display !== filtered) yield
  // one chart time per bar first (its own piece), then each array over it
  chartTimesFor(display, r.adjustTime)
  yield
  // (renderPlan.lwcSafeData) each array is also checked drawable here, so the switch's setData does not scan it again
  if (!hasDerived(display, 'ohlcBase', r.ohlc.sig)) { lwcSafeData(deriveOhlcBase(display, r)); yield }
  // (2026-12-13) a chart whose type never draws its close series asks for none (chart/closeDataGate.js)
  if (r.close.on !== false && !hasDerived(display, 'close', r.close.sig)) { lwcSafeData(deriveClose(display, r)); yield }
  const hvc = deriveHvc(filtered, r)
  yield
  // the volume under the very extremes the arriving chart will name (null when it does not mark them)
  if (r.vol.on) { lwcSafeData(deriveVol(filtered, hvc, deriveVolExtremes(filtered, r), r)); yield }
  if (r.volMa.on) { lwcSafeData(deriveVolMa(filtered, r)); yield }
  nfCount('barsPrepared')
  const binder = c.engineRef.current ? c.engineRef.current.binder : null
  if (binder && typeof binder.prepare === 'function') {
    yield* binder.prepare({ bars: filtered, sym, newestBarIsForming: newestBarIsFormingOf(snap), points: rank < POINTS_RANKS })
  }
}

/**
 * The chart's half: after it paints `sym`, prepare the rows a list published around it, and again when a
 * list publishes later or one of those rows' bars changes.
 * @param {{on: boolean, sym: string, tf: string, showExtended: boolean, engineRef: object, recipes: object|null,
 *   rows?: object[]|null, viewWindow?: {to: number}|null}} o   `rows`: the rows the chart shows (held against the
 *   derived-bars budget); `viewWindow`: the window the chart reads at a date the member went to (chart/viewWindow)
 */
export function useNeighborFrames({ on, sym, tf, showExtended, engineRef, recipes, rows = null, viewWindow = null, tfBar = null }) {
  // (review of #2996, F2) the host's timeframe bar (custom 4h / 2h / 45m included), as the hidden layer reads it
  const tfBarRef = useRef(tfBar)
  tfBarRef.current = tfBar
  const [owner] = useState(() => ({}))   // this chart, as the idle queue's owner
  // what a queued piece reads when it runs: this chart's LATEST recipes and view (written after each commit)
  const recipesRef = useRef(recipes)
  const viewRef = useRef({ tf, showExtended, viewWindow })
  useLayoutEffect(() => {
    recipesRef.current = recipes
    viewRef.current = { tf, showExtended, viewWindow }
  })
  const live = !!(on && BARSTORE && neighborFramesOn() && idleSupported() && sym && tf && recipes && recipes.plain)
  // the row on screen: its derived values stay while it is shown, whatever the budget (neighborFrames.holdRow)
  useLayoutEffect(() => { holdRow(owner, 'shown', live ? rows : null) }, [owner, live, rows])
  useEffect(() => () => releaseRows(owner), [owner])
  useEffect(() => {
    if (!live) return undefined
    const symU = String(sym).toUpperCase()
    const store = getBarStore()
    const ctx = { recipes: () => recipesRef.current, view: () => viewRef.current, engineRef, owner }
    let alive = true
    let raf = 0
    let timer = null
    let landed = null   // a typed next symbol's rows just landed
    let watched = []
    let habitTimer = null
    let habitTries = 0
    const unwatch = () => { if (landed != null) { clearTimeout(landed); landed = null } for (const off of watched) { try { off() } catch { /* gone */ } } watched = [] }
    const schedule = () => {
      if (!alive) return
      cancelIdleFor(owner)
      const order = scanNeighborsFor(symU).slice(0, PREPARE_RANKS)
      order.forEach((n, rank) => scheduleIdle(owner, rank, prepareRow(n, rank, ctx)))
      // (lane C, PR 1.5) then this chart's own symbol at the member's habitual next timeframes
      const v0 = viewRef.current
      const bar = Array.isArray(tfBarRef.current) && tfBarRef.current.length ? tfBarRef.current : [...TF_ORDER, String(v0.tf)]
      const habit = v0.viewWindow ? [] : habitualTfs(v0.tf, { k: HABIT_TF_RANKS, available: bar })   // not at a date (its windows are another question)
      habit.forEach((htf, j) => scheduleIdle(owner, PREPARE_RANKS + j, prepareRow(symU, PREPARE_RANKS + j, ctx, htf)))
      // ⭐ a row whose bars change after it was prepared (its deeper history landed) is prepared again
      unwatch()
      const typed = typedNextFor(symU)
      for (const n of order) {
        const v = viewRef.current
        const key = chartKeyFor({ sym: n, resolvedTf: v.tf, showExtended: v.showExtended, replayCutoff: null, hasOverride: false, viewWindow: v.viewWindow || null })
        if (!key || !store.registry.has(key)) continue
        watched.push(store.registry.subscribe(key, () => {
          // ⭐ (2026-12-10) the typed ticker's rows: this one row, in idle time, before Enter (the list's rows wait as before)
          if (n === typed) {
            if (landed != null) clearTimeout(landed)
            landed = setTimeout(() => { landed = null; if (alive) scheduleIdle(owner, 0, prepareRow(n, 0, ctx)) }, TYPED_LANDED_MS)
          }
          if (timer != null) clearTimeout(timer)
          timer = setTimeout(() => { timer = null; schedule() }, REPREPARE_MS)
        }, { wake: 'base' }))
      }
      // a habitual timeframe's bars: watched like a row's; not in the store yet (its warm still asking): looked for again
      let missing = false
      for (const htf of habit) {
        const key = chartKeyFor({ sym: symU, resolvedTf: htf, showExtended: v0.showExtended, replayCutoff: null, hasOverride: false })
        if (!key) continue
        if (!store.registry.has(key)) { missing = true; continue }
        watched.push(store.registry.subscribe(key, () => {
          if (timer != null) clearTimeout(timer)
          timer = setTimeout(() => { timer = null; schedule() }, REPREPARE_MS)
        }, { wake: 'base' }))
      }
      if (habitTimer != null) { clearTimeout(habitTimer); habitTimer = null }
      if (missing && habitTries < HABIT_RETRIES) {
        habitTries += 1
        habitTimer = setTimeout(() => { habitTimer = null; schedule() }, HABIT_RETRY_MS)
      }
    }
    // after THIS paint: the frame the member is waiting for goes first
    raf = requestAnimationFrame(() => { raf = 0; schedule() })
    const offScan = subscribeScanNeighbors((c) => { if (c === symU && !raf) schedule() })
    return () => {
      alive = false
      if (raf) cancelAnimationFrame(raf)
      if (timer != null) clearTimeout(timer)
      if (habitTimer != null) clearTimeout(habitTimer)
      offScan()
      unwatch()
      cancelIdleFor(owner)
    }
  }, [live, sym, tf, showExtended, engineRef, owner])
}
