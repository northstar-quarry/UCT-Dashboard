// app/src/data/barStore/useBarSnapshot.js — React binding of the BarStore (P2b).
//
// useSyncExternalStore over one key: the component re-renders exactly when that key's
// snapshot identity changes (S10), and a key change returns the NEW key's snapshot in the
// same render — never the previous key's (S7). Subscribing starts the key's life cycle
// (hydrate, persist, live feed, network loop); unmounting the last subscriber stops it.

import { startTransition, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { getBarStore } from './index'
import { afterPaintEffectsOn, deferAfterPaint } from '../../utils/afterPaintQueue'
import { awayNow, boardHiddenNow, forwardWhileCurrent, forwardWhileShown, keptCurrentNow, layerOwnHidden, useLayerBoard, HIDDEN_CATCHUP_STARVE_MS, noteHiddenCatchUp, noteTransitionStarved, transitionsStarve, whenInputQuiet } from '../../components/chart/boardVisibility'

/** (#3753) the snapshot fields a chart renders from besides its bars (useBarSnapshotBars `data` / `error`: the strategy
 *  and indicator context, the header's readouts). The developing bar and the newest bar's forming flag are compared by
 *  value. */
const NON_BAR_FIELDS = ['sym', 'tf', 'tailStatus', 'verifiedThrough', 'completeThrough', 'error', 'status', 'restSeen', 'deviceRows', 'deviceExt', 'noDataReason', 'grid', 'cacheKey', 'extGapFrom']
const DEV_FIELDS = ['t', 'o', 'h', 'l', 'c', 'v']
/** Every snapshot field sameNonBarFields compares (a rail classifies each field the store's snapshot carries against
 *  this list: useBarSnapshot.snapshotFields.test.js). */
export const SNAPSHOT_FIELDS_COMPARED = Object.freeze([...NON_BAR_FIELDS, 'newestForming', 'developing'])
/** Are two snapshots of one key the same in everything but their bars? */
export function sameNonBarFields(a, b) {
  if (a === b) return true
  if (!a || !b) return false
  for (const k of NON_BAR_FIELDS) if ((a[k] ?? null) !== (b[k] ?? null)) return false
  const fa = a.newestForming ?? null, fb = b.newestForming ?? null
  if ((fa?.t ?? null) !== (fb?.t ?? null) || (fa?.forming ?? null) !== (fb?.forming ?? null)) return false
  const da = a.developing ?? null, db = b.developing ?? null
  if (!da !== !db) return false
  if (da && da !== db) for (const k of DEV_FIELDS) if (da[k] !== db[k]) return false
  return true
}

/**
 * @param {string|null} key   a barStore key (types.keyOf) or null (nothing subscribed)
 * @param {{depth?:number, session?:'rth'|'eth', priority?:'visible'|'urgent'|'grid'|'background', store?:object, wake?:'all'|'base'}} [opts]
 * @returns {import('./types').Snapshot|null}
 */
/** (diagnostics and rails) how many shown-chart changes rendered as an older-rows transition */
const _olderStats = { transitions: 0 }
export function olderRowsStats() { return { ..._olderStats } }
/** (diagnostics and rails, cold-switch unit 2) old-key teardowns moved after the frame */
const _swapStats = { teardownsDeferred: 0 }
export function afterPaintSwapStats() { return { ..._swapStats } }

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

export function useBarSnapshot(key, { depth = 0, session = 'rth', priority = 'visible', store = null, wake = 'all' } = {}) {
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
  const subNow = useCallback((syncCb) => {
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
  // ⚡⚡ (2026-12-22, cold-switch unit 2) A SWITCH ENDS ITS OLD KEY'S SUBSCRIPTION AFTER THE FRAME. A press on the shown chart
  // commits in the sync lane, so React runs this hook's subscription swap in the press's own task, before the browser
  // paints. The old key's half (its teardown: the store's persist, live feed and network refs, the registry release) is
  // 1.9 ms of a cold two-chart switch at 3x CPU (unit-1 profiles, 16 switches) and draws nothing: it waits for the frame
  // (utils/afterPaintQueue). Meanwhile the old key's store changes reach a callback whose snapshot is the new key's, so
  // React finds nothing to render.
  // ⛔ THE NEW KEY'S SUBSCRIBE STAYS IN THE PRESS: it starts the key's request, and a chart that holds for an answer (a
  // timeframe hold, a copy the device rule refuses) must not wait a frame more for it to leave.
  // ⛔ Only for a key change on a shown layer: an unmount (and a hidden layer, whose passive phase is not a press's) ends at
  // once, as before. KILL SWITCH: localStorage `uct.afterPaintEffects.off` = '1' ends in the press.
  // (an unmount ends the current subscription at once: the key it names is the hook's own)
  const keyNowRef = useRef(key)
  keyNowRef.current = key
  const endsRef = useRef(new Set())   // the teardowns waiting for the frame
  useLayoutEffect(() => {
    const ends = endsRef.current
    return () => { for (const e of [...ends]) { ends.delete(e); if (e.cancel()) e.close() } }
  }, [])
  const sub = useCallback((syncCb) => {
    const close = subNow(syncCb)
    return () => {
      if (key && keyNowRef.current !== key && afterPaintEffectsOn() && !(layer && boardHiddenNow(layer))) {
        _swapStats.teardownsDeferred += 1
        const ends = endsRef.current
        const e = { close, cancel: null, ran: false }
        e.cancel = deferAfterPaint(() => { e.ran = true; ends.delete(e); close() })
        if (!e.ran) ends.add(e)   // (a hidden document runs it at once: nothing waits)
        return
      }
      close()
    }
  }, [subNow, key, layer])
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
  // ⚡ (2026-12-20) a key this hook has not rendered yet is read as its subscribe will leave it (index.js `primeRender`):
  // one render per switch, never a second one the subscribe's hydrate forced before the paint
  // ⛔ (2026-12-22) ONLY ON A LAYER THAT IS SHOWN. A press on the shown chart commits in the sync lane, so its passive
  // phase (the subscribe's hydrate) runs in the press's own task, before the paint: reading the copy first saves a whole
  // pass there. A HIDDEN layer's re-target renders in a scheduler task and its passive phase is a LATER task: primed, the
  // copy's decode and ingest moved in FRONT of the pass a flip waits for. The first A/B of the prime (2026-12-21, four
  // pairs at 3x CPU) read click <= 60 ms 54% against 68%: a React task was running across the click in 39 of 328
  // clicks (median 128 ms) against 19 of 339 (89 ms). A hidden layer keeps its subscribe's hydrate, as before the prime.
  const primedRef = useRef(null)
  if (key && primedRef.current !== key) {
    primedRef.current = key
    if (!(layer && boardHiddenNow(layer))) { try { s.primeRender?.(key) } catch { /* the subscribe hydrates */ } }
  }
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
