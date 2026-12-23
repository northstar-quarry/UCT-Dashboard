// app/src/data/barStore/useBarSnapshot.js — React binding of the BarStore (P2b).
//
// useSyncExternalStore over one key: the component re-renders exactly when that key's
// snapshot identity changes (S10), and a key change returns the NEW key's snapshot in the
// same render — never the previous key's (S7). Subscribing starts the key's life cycle
// (hydrate, persist, live feed, network loop); unmounting the last subscriber stops it.

import { startTransition, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { getBarStore } from './index'
import { legacyBars } from './adapter'
import { barsContentEqual } from '../../components/chart/doubleBuffer'
import { awayNow, boardHiddenNow, forwardWhileCurrent, forwardWhileShown, keptCurrentNow, layerOwnHidden, useLayerBoard, HIDDEN_CATCHUP_STARVE_MS, noteHiddenCatchUp, noteTransitionStarved, transitionsStarve, whenInputQuiet } from '../../components/chart/boardVisibility'

/** (#3753) the snapshot fields a chart renders from besides its bars (useBarSnapshotBars `data` / `error`: the strategy
 *  and indicator context, the header's readouts). The developing bar and the newest bar's forming flag are compared by
 *  value. */
const NON_BAR_FIELDS = ['sym', 'tf', 'tailStatus', 'verifiedThrough', 'completeThrough', 'error', 'status', 'restSeen', 'deviceRows', 'deviceExt', 'noDataReason', 'grid', 'cacheKey', 'extGapFrom']
const DEV_FIELDS = ['t', 'o', 'h', 'l', 'c', 'v']
/** Every snapshot field sameNonBarFields compares (a rail classifies each field the store's snapshot carries against
 *  this list: useBarSnapshot.snapshotFields.test.js). */
export const SNAPSHOT_FIELDS_COMPARED = Object.freeze([...NON_BAR_FIELDS, 'newestForming', 'developing'])
/** The compared fields but the developing bar's values: the marks, the forming flag, and a developing bar on both sides
 *  or on neither (sameNonBarFields and redrawsNothing share it, so neither can forget a field the other compares). */
function _sameMarks(a, b) {
  for (const k of NON_BAR_FIELDS) if ((a[k] ?? null) !== (b[k] ?? null)) return false
  const fa = a.newestForming ?? null, fb = b.newestForming ?? null
  if ((fa?.t ?? null) !== (fb?.t ?? null) || (fa?.forming ?? null) !== (fb?.forming ?? null)) return false
  return !(a.developing ?? null) === !(b.developing ?? null)
}
/** The marks equal and the developing bar, when there is one, of the SAME bucket: its values are the developing channel's
 *  to paint (useBarSnapshotBars devFlushTakes), never a reason to render. */
function _sameButDevValues(a, b) {
  if (!_sameMarks(a, b)) return false
  const da = a.developing ?? null, db = b.developing ?? null
  return !da || da.t === db.t
}
/** Are two snapshots of one key the same in everything but their bars? */
export function sameNonBarFields(a, b) {
  if (a === b) return true
  if (!a || !b) return false
  if (!_sameMarks(a, b)) return false
  const da = a.developing ?? null, db = b.developing ?? null
  if (da && da !== db) for (const k of DEV_FIELDS) if (da[k] !== db[k]) return false
  return true
}

/** The most closed rows redrawsNothing compares (chart/doubleBuffer BARS_EQUAL_MAX: a longer pair is not compared, and
 *  the change renders at once as before). */
export const REDRAW_ROWS_MAX = 60_000
// (a bars array is one revision, never written again: reducer freezeBar / finalize. A pair walked once is remembered by
// the arrays' identity, weakly both ways)
const _rowsMemo = new WeakMap()   // bars -> WeakMap(bars -> boolean)
function _sameClosedRows(a, b) {
  if (a === b) return Array.isArray(a)
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || !a.length || a.length > REDRAW_ROWS_MAX) return false
  const known = _rowsMemo.get(a)?.get(b)
  if (known !== undefined) return known
  let eq = true
  // (newest first: a live change differs at the end)
  for (let i = a.length - 1; i >= 0; i--) {
    const x = a[i], y = b[i]
    if (x === y) continue
    if (!x || !y || typeof x !== 'object' || typeof y !== 'object') { eq = false; break }
    for (const k of DEV_FIELDS) if (x[k] !== y[k]) { eq = false; break }
    if (!eq) break
  }
  let m = _rowsMemo.get(a)
  if (!m) { m = new WeakMap(); _rowsMemo.set(a, m) }
  m.set(b, eq)
  return eq
}
/**
 * ⚡ (2026-12-21, a rig build that tallied why each change of a shown chart's base rendered synchronously, after hours, 105
 * switches on a two-chart board: 24 of 462 changes redrew nothing, 37 more were olderRowsOnly but for a bar that had
 * ticked; each a synchronous render of the whole chart, ~20 ms on the low-end rig, 0.5-1.2 s after the press)
 * DOES `next` REDRAW NOTHING OF THE CHART THAT RENDERED `shown`? Every CLOSED row
 * equal by value (t/o/h/l/c/v, the whole of a drawn bar), every other field the chart renders from equal, and the
 * developing bar, when there is one, of the SAME bucket: its values are the developing channel's to paint (it takes a
 * flush of such a base: useBarSnapshotBars devFlushTakes). What moved is the store's own bookkeeping. On every switch the
 * stream re-sends the last ~15 minutes of closed bars (lib/barsStreamManager), and a final that restates a row a LOCAL
 * copy holds (the device's, which the switch painted) re-sources that row (reducer `_wins`: the row is the stream's now,
 * so a later server answer competes with it by its rules): a new bars array, the same candles, once per final.
 * A predicate of PRIORITY only, as olderRowsOnly: the render it defers reads the store's snapshot of now.
 */
export function redrawsNothing(shown, next) {
  if (!shown || !next || shown === next || shown.key !== next.key) return false
  if (!Array.isArray(shown.bars) || !Array.isArray(next.bars) || !shown.bars.length) return false
  if (!_sameButDevValues(shown, next)) return false
  return _sameClosedRows(shown.bars, next.bars)
}

/**
 * @param {string|null} key   a barStore key (types.keyOf) or null (nothing subscribed)
 * @param {{depth?:number, session?:'rth'|'eth', priority?:'visible'|'urgent'|'grid'|'background', store?:object, wake?:'all'|'base'}} [opts]
 * @returns {import('./types').Snapshot|null}
 */
/** (diagnostics and rails) how many shown-chart changes rendered as an older-rows transition (`transitions`), and how
 *  many as a transition because they redraw nothing (`quiet`: redrawsNothing) */
const _olderStats = { transitions: 0, quiet: 0, skipped: 0 }
export function olderRowsStats() { return { ..._olderStats } }

/**
 * ⚡⚡ (2026-12-23, R1 one render per chart per switch: the slow device re-rendered a shown chart ~4.6 times synchronously
 * per switch, ~30 ms each there) DOES THE CHART THAT RENDERED `shown` DRAW `next` EXACTLY AS IT DRAWS `shown`? The same
 * key; every field the chart renders from equal (sameNonBarFields: the compared marks, the newest row's forming flag, the
 * developing bar BY VALUE); and the bars the chart is handed (adapter legacyBars, the developing row included) equal bar
 * for bar by value (doubleBuffer barsContentEqual, memoised per pair of frozen arrays). Every other snapshot field is the
 * store's bookkeeping, classified one by one with the reason it cannot change a drawn pixel
 * (useBarSnapshot.snapshotFields.test.js IGNORED). The ONE authority for "draws the same": useBarSnapshotBars
 * drawsSameBase (the developing channel's flush rule and the flip's deferred catch-up) is this.
 * Such a change RENDERS NOTHING: the hook keeps returning `shown` (useSyncExternalStore then bails out) until a change
 * that draws differently comes. A value comparison, never a heuristic: above BARS_EQUAL_MAX rows it answers no and the
 * change renders as before.
 */
export function drawnEqual(shown, next) {
  if (!shown || !next) return false
  if (shown === next) return true
  if (shown.key !== next.key) return false
  if (!sameNonBarFields(shown, next)) return false
  if (shown.bars === next.bars) return true
  return barsContentEqual(legacyBars(shown), legacyBars(next))
}
/** drawnEqual that never throws (a throw answers no: the change renders as before) */
function _drawnEqualSafe(shown, next) {
  try { return drawnEqual(shown, next) } catch { return false }
}

/** (boardVisibility.forwardWhileCurrent `smallFromShown`) The most newest rows a SMALL catch-up adds. */
export const SMALL_CATCHUP_ROWS = 8
/**
 * Is `next` a SMALL change of `shown` (the snapshot a chart last rendered)? The same history (history rev, cache key,
 * adjustment basis), the same first row, every row `shown` held but its newest still at its time, and at most
 * SMALL_CATCHUP_ROWS rows added: the newest rows moved, nothing older did. A chart renders it as an append.
 */
export function smallCatchUp(shown, next) {
  if (!shown || !next || shown === next) return false
  const a = shown.bars
  const b = next.bars
  // (review of #3843) the SAME bars array is no catch-up of rows (a status, tail or grid field moved): the normal path
  if (a === b || !Array.isArray(a) || !Array.isArray(b) || !a.length || !b.length) return false
  if (shown.historyRev !== next.historyRev || shown.cacheKey !== next.cacheKey || shown.adjBasis !== next.adjBasis) return false
  const added = b.length - a.length
  if (added < 0 || added > SMALL_CATCHUP_ROWS) return false
  if (a[0]?.t !== b[0]?.t) return false
  const k = a.length - 2
  return k < 0 || a[k]?.t === b[k]?.t
}

/**
 * ⚡ (2026-12-04, the owner's board: after a fresh ticker the SHOWN charts re-rendered synchronously on every step of its
 * deeper history, 100-250 ms tasks, and a key pressed in the 3-4 s after waited behind them) Is `next` only OLDER rows
 * added in front of what `shown` held? More rows, the shown rows at the end of the new ones (the first shown row at its
 * offset), the newest row unchanged by value, and every other rendered field the same. Such a change moves nothing on
 * screen (the rows are left of the render window), so the shown chart renders it as an interruptible TRANSITION. A
 * predicate of PRIORITY only: whatever it answers, the render reads the store's snapshot of now.
 * ⛔ (2026-12-21, measured on the rig, after hours: 22 of 148 changes of a shown chart's base were a deep history joined
 * under a developing bar that had TICKED since the chart's last render, each a synchronous full setData) THE DEVELOPING
 * BAR IS COMPARED BY ITS BUCKET, NOT ITS VALUES. Its values move with every trade and are painted by the developing
 * channel, never by this render; compared by value, the history of any symbol that trades joined synchronously, which
 * is the case this rule was written for. A bar opened, closed or of another bucket is still no older-rows change.
 */
export function olderRowsOnly(shown, next) {
  if (!shown || !next || shown === next) return false
  const a = shown.bars
  const b = next.bars
  if (a === b || !Array.isArray(a) || !Array.isArray(b) || !a.length || b.length <= a.length) return false
  if (!_sameButDevValues(shown, next)) return false
  const off = b.length - a.length
  if (a[0]?.t !== b[off]?.t) return false
  const x = a[a.length - 1], y = b[b.length - 1]
  if (!x || !y) return false
  if (x !== y) for (const k of DEV_FIELDS) if (x[k] !== y[k]) return false
  return true
}

export function useBarSnapshot(key, { depth = 0, session = 'rth', priority = 'visible', store = null, wake = 'all', skipGate = null } = {}) {
  const s = store ?? getBarStore()
  // ⛔⛔ (R1, review of its first run: useBarSnapshotBars.wmSavedCopy T8 stayed HELD, a blank chart, when the device's newer
  // copy of the same candles landed) THE CHART'S RENDER READS MORE THAN ITS SNAPSHOT: holds and refusals, the request in
  // flight, the edge's proof. `skipGate` (the chart's own: useBarSnapshotBars) says whether its LAST COMMIT drew the
  // snapshot as is and nothing it reads beside the snapshot moved since; only then may a change that draws the same be
  // skipped. No gate: the snapshot is all the reader renders from.
  const gateRef = useRef(skipGate)
  gateRef.current = skipGate
  const _gateOk = () => { const g = gateRef.current; if (!g) return true; try { return g() === true } catch { return false } }
  // wake 'base': re-render only on BASE changes (the registry's split notify); the snapshot
  // returned is the one as of the last base change — a developing-bar tick never re-renders.
  const base = wake === 'base'
  // ⭐ (2026-11-27, board keep-alive, layer mode; boardVisibility.js) a hidden layer board KEEPS its key subscribed (its
  // network loop and live feed keep the store current, and a subscribed key is never evicted) but is not re-rendered
  // by it: while hidden the hook reads the snapshot it HELD at the hide. The show catches up in its own task: React
  // re-reads the store and re-renders only when the snapshot moved while hidden (review of #2901, M2: the first frame
  // after a show is never a stale one).
  const layer = useLayerBoard()
  const heldRef = useRef(null)
  // ⭐ (2026-11-28, the Extended / Regular hours press) THE SESSION IS NOT PART OF THE SUBSCRIPTION'S IDENTITY: a new
  // session on the same key RETUNES the subscription (barStore index.js `_start` retune: its request and live feed),
  // where a new `sub` unsubscribed and resubscribed the key and restarted its whole life cycle in the press. Read at
  // subscribe time (a new key subscribes in the session of the render that named it), retuned by the effect below.
  const sessionRef = useRef(session)
  sessionRef.current = session
  const subRef = useRef(null)
  // ⚡ (2026-11-30) a hidden CURRENT layer's idle re-render is a TRANSITION (boardVisibility forwardWhileCurrent
  // `idleNotify`): React renders it interruptibly and reads the live base snapshot (`get` below) as it renders; the show,
  // a flush and the prompt pass stay synchronous through `cb`
  const [idleTick, setIdleTick] = useState(0)
  // (review of #3482, F1) each scheduled transition's commit report, by the tick it renders: told from a layout effect of
  // the commit that shows that tick (or a later one), never before
  const idleSeqRef = useRef(0)
  const idleDoneRef = useRef([])   // [{ tick, done }]
  // (#3753) the snapshot this hook's last COMMIT rendered (a layout effect: a render React discards never counts), and
  // the base feed's forwarder (a flip that proved the shown data current defers its catch-up: `deferring()`)
  const shownRef = useRef(null)
  const fwdRef = useRef(null)
  const sub = useCallback((syncCb) => {
    if (!key) return () => {}
    // ⚡ (2026-12-04) the SHOWN chart: a change that only adds older rows (olderRowsOnly) renders as a transition (React
    // yields to a key every few ms); every other change, and every catch-up a show or a flush runs, stays synchronous
    // ⚡ (2026-12-21) ...and so does a BASE change that redraws nothing (redrawsNothing: the closed rows and every rendered
    // field equal by value, the developing bar still the channel's). Each was a synchronous render of the whole chart in
    // the stream frame's own task, one per restated final of the burst a switch's subscription brings, in front of the
    // next key; as transitions the burst is ONE interruptible render, and a key that re-targets the chart drops it. Only
    // the chart's base feed (`wake: 'base'`): a reader of every change (`all`) has no developing channel to paint for it.
    const cb = (...args) => {
      const sh = shownRef.current
      let older = false, quiet = false
      if (sh && sh.key === key && !(layer && boardHiddenNow(layer))) {
        try {
          const next = base ? s.getBaseSnapshot(key) : s.getSnapshot(key)
          // ⚡⚡ (R1) a change that draws nothing renders nothing: not a transition, no state bump; `get` keeps returning
          // the shown snapshot for it (the same predicate, so React's own re-read agrees)
          if (next !== sh.snap && _gateOk() && _drawnEqualSafe(sh.snap, next)) { _olderStats.skipped += 1; return }
          older = olderRowsOnly(sh.snap, next)
          quiet = !older && base && redrawsNothing(sh.snap, next)
        } catch { older = false; quiet = false }
      }
      if (!older && !quiet) { syncCb(...args); return }
      if (older) _olderStats.transitions += 1; else _olderStats.quiet += 1
      const tick = ++idleSeqRef.current
      startTransition(() => setIdleTick(tick))
    }
    // a CURRENT layer (the double-buffered row) keeps its BASE feed: re-rendered in an idle task while hidden
    // (Lane G) on a KEPT current board every other feed is caught up in an idle task about once a second
    // ⭐⭐ (2026-12-14, boardVisibility HIDDEN_CATCHUP_STARVE_MS: the low-end rig's arrow presses refused 'stale' 38 of 67) THE
    // CATCH-UP'S TRANSITION, WATCHED: still uncommitted (its report not told: `idleDoneRef`) HIDDEN_CATCHUP_STARVE_MS after it
    // was scheduled, the same bump is made again OUTSIDE the transition once input is quiet (a render React does not yield
    // in, so the next urgent update cannot restart it), and the starve is counted (`noteTransitionStarved`); while the page
    // starves repeatedly (`transitionsStarve`: a rolling-window rate, never one starve) every catch-up is that plain bump
    // from the start. Either commit shows a tick >= the transition's: its report is told
    // by the layout effect below, as ever. Not watched where a commit is not expected (a hidden document, a board away or
    // kept: their catch-ups take other paths).
    let watch = null
    const unwatch = () => { if (watch) { watch(); watch = null } }
    const waiting = (done) => idleDoneRef.current.some((e) => e.done === done)
    const watchable = () => !(typeof document !== 'undefined' && document.hidden === true) && !awayNow(layer) && !keptCurrentNow(layer)
    const f = base && layer?.current
      ? forwardWhileCurrent(layer, cb, () => syncCb(), { idleNotify: (done) => {
        const tick = ++idleSeqRef.current
        idleDoneRef.current.push({ tick, done })
        if (transitionsStarve()) { noteHiddenCatchUp('plain'); setIdleTick(tick); return }
        startTransition(() => setIdleTick(tick))
        unwatch()
        let quiet = null
        const timer = setTimeout(() => {
          if (!waiting(done) || !watchable()) return
          noteHiddenCatchUp('starved')
          noteTransitionStarved('catch-up')
          quiet = whenInputQuiet(() => {
            quiet = null
            if (!waiting(done)) return
            noteHiddenCatchUp('plain')
            setIdleTick(++idleSeqRef.current)
          })
        }, HIDDEN_CATCHUP_STARVE_MS)
        watch = () => { clearTimeout(timer); if (quiet) quiet() }
      }, sameAsShown: () => {
        const sh = shownRef.current
        return !!sh && sh.key === key && sameNonBarFields(sh.snap, s.getBaseSnapshot(key))
      }, smallFromShown: () => {
        const sh = shownRef.current
        return !!sh && sh.key === key && smallCatchUp(sh.snap, s.getBaseSnapshot(key))
      }, promptChange: () => {
        // (2026-12-11) the device's copy joined the saved one this layer drew (persist `_seen`: a hidden layer is seen by
        // nobody): drawn at the next quiet moment, so the press that comes flips to it
        const sh = shownRef.current
        return !!sh && sh.key === key && sh.snap?.source !== 'device' && s.getBaseSnapshot(key)?.source === 'device'
      } })
      : forwardWhileShown(layer, cb, () => syncCb(), { idle: true })
    // ⭐ (2026-12-01) a hidden layer's subscription says so: the store keeps its key's DEPTH (the lake) for when it is
    // shown, or a quiet moment (network `_owe`); its first answer comes as any other's. The layer's show / hide is told on.
    const off = s.subscribe(key, f.cb, { depth, session: sessionRef.current, priority, wake: base ? 'base' : 'all', hidden: !!layer && boardHiddenNow(layer), unseen: layerOwnHidden(layer) })
    subRef.current = off
    fwdRef.current = f
    const offVis = layer && typeof layer.subscribe === 'function' && typeof off.setHidden === 'function'
      ? layer.subscribe(() => { try { off.setHidden(boardHiddenNow(layer), layerOwnHidden(layer)) } catch { /* ignore */ } })
      : null
    return () => { if (subRef.current === off) subRef.current = null; if (fwdRef.current === f) fwdRef.current = null; if (offVis) offVis(); unwatch(); f.stop(); off() }
  }, [s, key, depth, priority, base, layer])
  useEffect(() => { subRef.current?.retune?.({ session }) }, [session])
  const get = useCallback(() => {
    if (!key) return null
    const held = heldRef.current
    if (layer && held && held.key === key && boardHiddenNow(layer) && !(base && layer.current) && !keptCurrentNow(layer)) return held.snap
    // ⛔ (#3753 review, 3) THE SHOWN LAYER'S CATCH-UP IS DEFERRED (the flip proved its bars AND every other field it renders
    // equal to the store's): a render that comes anyway meanwhile (the idle transition queued before the show) renders
    // the snapshot the chart already draws, never a new identity of the same data (a full setData in the task after the
    // key). The deferred catch-up, or any store change, ends it (forwardWhileCurrent clears `deferring` first).
    const sh = shownRef.current
    if (sh && sh.key === key && fwdRef.current?.deferring?.()) return sh.snap
    const now = base ? s.getBaseSnapshot(key) : s.getSnapshot(key)
    // ⚡⚡ (R1) THE SHOWN CHART KEEPS ITS SNAPSHOT WHILE THE STORE'S DRAWS THE SAME (drawnEqual): a new identity of the same
    // drawing is never a render. Only a SHOWN chart of the SAME key (a key change, a hidden layer and its show read the
    // store as before); the first change that draws differently is returned, and renders, as ever.
    if (sh && sh.key === key && now !== sh.snap && !(layer && boardHiddenNow(layer)) && _gateOk() && _drawnEqualSafe(sh.snap, now)) return sh.snap
    return now
  }, [s, key, base, layer])
  const snap = useSyncExternalStore(sub, get, get)
  useLayoutEffect(() => { shownRef.current = { key, snap } })
  useLayoutEffect(() => {
    const q = idleDoneRef.current
    if (!q.length) return
    const left = []
    for (const e of q) { if (e.tick <= idleTick) { try { e.done() } catch { /* a report only */ } } else left.push(e) }
    idleDoneRef.current = left
  })
  if (!layer || !boardHiddenNow(layer) || keptCurrentNow(layer)) heldRef.current = { key, snap }
  return snap
}
