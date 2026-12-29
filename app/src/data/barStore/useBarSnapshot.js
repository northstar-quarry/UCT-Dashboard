// app/src/data/barStore/useBarSnapshot.js — React binding of the BarStore (P2b).
//
// useSyncExternalStore over one key: the component re-renders exactly when that key's
// snapshot identity changes (S10), and a key change returns the NEW key's snapshot in the
// same render — never the previous key's (S7). Subscribing starts the key's life cycle
// (hydrate, persist, live feed, network loop); unmounting the last subscriber stops it.

import { startTransition, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { getBarStore } from './index'
import { awayNow, boardHiddenNow, forwardWhileCurrent, forwardWhileShown, keptCurrentNow, layerOwnHidden, useLayerBoard, HIDDEN_CATCHUP_STARVE_MS, noteHiddenCatchUp, noteShowSyncWhy, noteTransitionStarved, transitionsStarve, whenInputQuiet } from '../../components/chart/boardVisibility'
import { pressLateCatchUpOn } from '../../components/chart/pressSwitch'

/** (#3753) the snapshot fields a chart renders from besides its bars (useBarSnapshotBars `data` / `error`: the strategy
 *  and indicator context, the header's readouts). The developing bar and the newest bar's forming flag are compared by
 *  value. (2026-12-29) `deviceDayOk`: a D copy's word for the chart's daily paint (status.deviceDayProvenOf): gained or lost,
 *  the chart renders again. */
const NON_BAR_FIELDS = ['sym', 'tf', 'tailStatus', 'verifiedThrough', 'completeThrough', 'error', 'status', 'restSeen', 'deviceRows', 'deviceExt', 'deviceDayOk', 'noDataReason', 'grid', 'cacheKey', 'extGapFrom']
const DEV_FIELDS = ['t', 'o', 'h', 'l', 'c', 'v']
/** Every snapshot field sameNonBarFields compares (a rail classifies each field the store's snapshot carries against
 *  this list: useBarSnapshot.snapshotFields.test.js). */
export const SNAPSHOT_FIELDS_COMPARED = Object.freeze([...NON_BAR_FIELDS, 'newestForming', 'developing'])
// ⚡⚡ (2026-12-28, the press profile, design A, part 2: 19 of 52 click swaps re-rendered the layer they showed INSIDE the
// press, handler p50 11.4 ms against 3.8, and that render wrote nothing to the page in 18 of them) THE ANSWER STAMPS. A
// server answer that restates rows the store already holds leaves the bars as they are and moves two stamps:
// `verifiedThrough` (how far the server vouches for the rows) and `completeThrough` (the end of the newest sealed
// bucket). A flip that proved the shown layer's BARS the store's of now, and finds the snapshot it drew different ONLY in
// those, shows a chart that is already the one its catch-up would draw: with chart/pressSwitch `pressLateCatchUpOn` that
// catch-up runs after the paint (`sameShownFields`, below), as it does when nothing moved at all.
// ⛔ ONLY THESE TWO, AND WHY (the readers are listed and counted in useBarSnapshot.answerStamps.test.js: a new one fails it):
//   - what draws from them is the store's own `status` (status.js: verified or not) and `developing` (a bar leaves it when
//     its bucket is sealed), and both are still compared: a stamp that changes either is no longer "only a stamp";
//   - the chart itself reads them as `data.verified_through` / `data.complete_through` (useBarSnapshotBars) into its
//     currentness verdict (StockChart `barCurrentness`), which is written to attributes for tests and harnesses and
//     drawn nowhere (the status pill is not rendered: owner, 2026-11-11).
// ⛔ EVERYTHING ELSE STAYS IN THE PRESS, the other "the server has answered" marks included:
//   - `restSeen` decides whether the chart reads the answer at all (`data`): with it the newest bar's forming flag reaches
//     every indicator's and strategy's run, the developing bar becomes drawable (viewDevelopingOf), and the local copy's
//     paint rules stop applying (useBarSnapshotBars `_localOnly`: the extended-hours gap, the daily and weekly authority);
//   - `deviceRows` moves without the rows only when a device copy JOINS, which the device rules must judge before a paint;
//   - `tailStatus`, `status`, `error`, the forming flag and the developing bar are what the chart draws from.
// ⛔⛔ (2026-12-28, the review of #6671, finding 1) ...AND ONLY BETWEEN TWO SNAPSHOTS THAT BOTH HOLD A SERVER ANSWER
// (`restSeen` on the one the chart drew AND on the store's of now: `_stampsReleased`). The store's prefetch.edgeSettled
// reads the LIVE entry's proof (`verifiedThrough`, `verifiedAt`) while the chart renders, and for a LOCAL copy (status
// `provisional`) that proof chooses the rows drawn: the whole copy, or the stale context less its last candle
// (useBarSnapshotBars `chosen`). A saved copy that joins with a later proof and the same rows moved a stamp and nothing
// compared, the swap showed the stale context, and the catch-up after the paint drew one candle more: a second picture.
// `provisional` needs `restSeen` false (status.js deriveStatus, both arms), and so does the local layer's tail rule
// (`_localOnly`): between two answered snapshots no rule that chooses rows reads a stamp. Every other chart-side read of
// that proof is a hold of a timeframe or session press (a chart in one shows another frame and proved no flip to defer).
// The call sites are counted in useBarSnapshot.answerStamps.test.js (A7): a new one fails it.
export const ANSWER_STAMP_FIELDS = Object.freeze(['verifiedThrough', 'completeThrough'])
const DRAWN_FIELDS = NON_BAR_FIELDS.filter((k) => !ANSWER_STAMP_FIELDS.includes(k))
/** The first compared field in which two snapshots differ, among `fields`, the forming flag and the developing bar; null: none. */
function _firstDiff(a, b, fields) {
  for (const k of fields) if ((a[k] ?? null) !== (b[k] ?? null)) return k
  const fa = a.newestForming ?? null, fb = b.newestForming ?? null
  if ((fa?.t ?? null) !== (fb?.t ?? null) || (fa?.forming ?? null) !== (fb?.forming ?? null)
    || (fa?.unconfirmed === true) !== (fb?.unconfirmed === true)) return 'newestForming'
  const da = a.developing ?? null, db = b.developing ?? null
  if (!da !== !db) return 'developing'
  if (da && da !== db) for (const k of DEV_FIELDS) if (da[k] !== db[k]) return 'developing'
  return null
}
/** Are two snapshots of one key the same in everything but their bars? */
export function sameNonBarFields(a, b) {
  if (a === b) return true
  if (!a || !b) return false
  return _firstDiff(a, b, NON_BAR_FIELDS) === null
}
/** ...the same in everything a chart DRAWS from besides its bars: sameNonBarFields less the answer stamps. */
export function sameDrawnFields(a, b) {
  if (a === b) return true
  if (!a || !b) return false
  return _firstDiff(a, b, DRAWN_FIELDS) === null
}
/** Are the answer stamps released between these two snapshots? The switch on, and BOTH hold a server answer (above). */
const _stampsReleased = (a, b) => pressLateCatchUpOn() && a?.restSeen === true && b?.restSeen === true
/** THE SHOW'S PROOF (a flip's deferred catch-up, and the developing channel that feeds the chart meanwhile:
 *  useBarSnapshotBars drawsSameBase): does the snapshot a chart drew equal the store's of now in everything it draws from
 *  besides the bars? sameNonBarFields; with the switch on and a server answer in both, the answer stamps may have moved
 *  (sameDrawnFields). */
export function sameShownFields(a, b) {
  return _stampsReleased(a, b) ? sameDrawnFields(a, b) : sameNonBarFields(a, b)
}
/** (diagnostics) which compared field keeps a show's catch-up in the press (`sameShownFields` false); null: none. */
export function shownFieldMoved(a, b) {
  if (a === b) return null
  if (!a || !b) return 'snapshot'
  return _firstDiff(a, b, _stampsReleased(a, b) ? DRAWN_FIELDS : NON_BAR_FIELDS)
}

/**
 * @param {string|null} key   a barStore key (types.keyOf) or null (nothing subscribed)
 * @param {{depth?:number, session?:'rth'|'eth', priority?:'visible'|'urgent'|'grid'|'background', store?:object, wake?:'all'|'base'}} [opts]
 * @returns {import('./types').Snapshot|null}
 */
/** (diagnostics and rails) how many shown-chart changes rendered as an older-rows transition */
const _olderStats = { transitions: 0 }
export function olderRowsStats() { return { ..._olderStats } }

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
 */
export function olderRowsOnly(shown, next) {
  if (!shown || !next || shown === next) return false
  const a = shown.bars
  const b = next.bars
  if (a === b || !Array.isArray(a) || !Array.isArray(b) || !a.length || b.length <= a.length) return false
  if (!sameNonBarFields(shown, next)) return false
  const off = b.length - a.length
  if (a[0]?.t !== b[off]?.t) return false
  const x = a[a.length - 1], y = b[b.length - 1]
  if (!x || !y) return false
  if (x !== y) for (const k of DEV_FIELDS) if (x[k] !== y[k]) return false
  return true
}

// `drawn` (2026-12-26): a dated window's view, the drawn rows it needs (coverRows windowDrawnRows; network `_trimWindow`)
export function useBarSnapshot(key, { depth = 0, session = 'rth', priority = 'visible', store = null, wake = 'all', drawn = 0 } = {}) {
  const s = store ?? getBarStore()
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
    const cb = (...args) => {
      const sh = shownRef.current
      let older = false
      if (sh && sh.key === key && !(layer && boardHiddenNow(layer))) {
        try { older = olderRowsOnly(sh.snap, base ? s.getBaseSnapshot(key) : s.getSnapshot(key)) } catch { older = false }
      }
      if (!older) { syncCb(...args); return }
      _olderStats.transitions += 1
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
        if (!sh || sh.key !== key) return false
        const now = s.getBaseSnapshot(key)
        if (sameNonBarFields(sh.snap, now)) return true
        // ⚡ (2026-12-28, design A, part 2: ANSWER_STAMP_FIELDS, above) only the answer stamps moved: after the paint (`late`)
        if (sameShownFields(sh.snap, now)) { noteHiddenCatchUp('late'); return true }
        // (the rig, beside `showSync`) which field keeps this catch-up in the press
        noteShowSyncWhy(shownFieldMoved(sh.snap, now))
        return false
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
    const off = s.subscribe(key, f.cb, { depth, session: sessionRef.current, priority, wake: base ? 'base' : 'all', hidden: !!layer && boardHiddenNow(layer), unseen: layerOwnHidden(layer), ...(drawn > 0 ? { drawn } : {}) })
    subRef.current = off
    fwdRef.current = f
    const offVis = layer && typeof layer.subscribe === 'function' && typeof off.setHidden === 'function'
      ? layer.subscribe(() => { try { off.setHidden(boardHiddenNow(layer), layerOwnHidden(layer)) } catch { /* ignore */ } })
      : null
    return () => { if (subRef.current === off) subRef.current = null; if (fwdRef.current === f) fwdRef.current = null; if (offVis) offVis(); unwatch(); f.stop(); off() }
  }, [s, key, depth, priority, base, layer, drawn])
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
    return base ? s.getBaseSnapshot(key) : s.getSnapshot(key)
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
