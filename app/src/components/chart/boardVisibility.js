// The board keep-alive's visibility handle (2026-11-27, Stage 1: the chart's side; behind the workspace's flag).
//
// The workspace keeps the previous board mounted but hidden (React <Activity mode="hidden">, which runs every effect
// cleanup of the hidden tree). A cleanup cannot tell a hide from an unmount by itself, so each kept board hands its
// widgets ONE stable object through BoardVisibilityContext and sets its `state` BEFORE the commit that hides, shows or
// disposes the board: a cleanup running in that commit reads the board's fate. 'hidden' keeps a chart instance (no
// remove, no latch reset); 'visible' and 'disposed' let it go as before.
//
// ⛔ AND A KEPT CHART'S TEARDOWN LIVES ON THE HANDLE (review of #2880). <Activity> runs every cleanup at the HIDE; when the
// hidden board is deleted later, React runs none again, so a chart kept at the hide would never be removed. The chart
// registers its full teardown with `onDispose` when it keeps itself (the show takes it back), and the workspace calls
// `dispose()` on every path that drops a kept board: each registered teardown runs once.
//
// ⭐ THE LAYER MODE (2026-11-27, `uct.boardKeepAlive` = '2'; a handle made with `{ layer: true }`). The kept board stays
// mounted AND laid out (absolute, inset 0, visibility hidden, inert): no effect of it is cleaned up at the hide or re-run
// at the show, and no canvas changes size. Its work PAUSES instead, each piece reading the handle:
//   - `forwardWhileShown(vis, notify)`: a feed the board keeps (the bar store's keys and developing bars, the price and
//     bar streams) stays SUBSCRIBED, so its data stays current and nothing is evicted, but its React notifications are
//     MUTED while hidden; the show catches up SYNCHRONOUSLY in its own task (review of #2901, M2: never a stale frame),
//     and a reader whose value did not move is not re-rendered at either end;
//   - `whileBoardShown(vis, start)`: what costs work or network while hidden (the shared price poll's registration,
//     the legacy per-hook stream, a chart's membership of its group's switch decisions) stops at the hide and starts
//     again in the show's task;
//   - `boardHiddenNow(vis)` (read when it fires): intervals, polls, clocks and key shortcuts;
//   - `boardLoopGate(vis)`: the adaptive frame loops (parked while hidden, back on the next frame at the show);
//   - `useBoardHidden()` (reactive, re-renders its reader): only where a render must change (a chart leaving the
//     group decisions, ChartWidget).
// A layer handle never keeps a chart through a cleanup (`boardIsHiding` is false for it): a hidden board's unmount is a
// plain unmount.
//
// ⭐ FOR THE DOUBLE-BUFFERED NEXT ROW (2026-11-27), three more things a handle can be:
//   - CURRENT (`createBoardVisibility({ layer: true, current: true })`): hidden, everything above stays paused, except
//     the bar store's BASE feed, which `forwardWhileCurrent` keeps forwarding while hidden, each re-render in an idle
//     task (never in a key or input task): a slot shown next must already hold the current bars;
//   - QUIET (`vis.set(next, { quiet: true })`, or `vis.flip(next)`): the feeds' catch-ups and the loop gates run in
//     the flip's own task as ever; `useBoardHidden()` readers re-render after the next paint, so the flip's task
//     re-renders nothing;
//   - NESTED (`createBoardVisibility({ layer: true, parent })`, or `useNestedBoardVisibility()` under a board's
//     provider): a chart slot inside a board is hidden whenever ITS layer or the BOARD is not shown, and is told of
//     both. The layer CSS primitive is `boardLayerProps` (boardLayer.js), one definition for board and slot.
//
// ⭐ A KEPT BOARD IS CURRENT TOO (2026-11-28, Lane G): the workspace makes its LAYER board handles `current` and `kept`, so the
// bar store's base feed of what sits directly under a kept board stays forwarded (above), and a feed that opts in with
// `forwardWhileShown(vis, notify, catchUp, { idle: true })` (the chart's developing bar) is caught up in an idle task
// at most once per KEPT_IDLE_CATCHUP_MS while the board is kept (`keptCurrentNow`): a show then has (almost) nothing
// left to catch up, and what arrived since the last idle pass is still caught up in the show's own task (never a stale
// frame). A chart SLOT hidden in its own right (the double buffer's shadow) is not kept-current: as before.
//
// No provider (today, and with the flag off): the context is null and every chart behaves exactly as before.
import { createContext, useContext, useEffect, useState, useSyncExternalStore } from 'react'
import { registerShortcuts } from '../../pages/command/shortcutRegistry'
import { afterPaint as afterPaintCancelable } from '../../utils/afterPaint'

export const BoardVisibilityContext = createContext(null)

function afterPaint(fn) {
  if (typeof requestAnimationFrame !== 'function') { setTimeout(fn, 0); return }
  requestAnimationFrame(() => { setTimeout(fn, 0) })
}

/** A kept board's handle: `state` is 'visible' | 'hidden' | 'disposed', written by the workspace only. `layer`: the
 *  layer mode's handle (above); without it the handle is the <Activity> mode's, and nothing reads it as paused.
 *  `current`: a hidden layer whose bar BASE feed stays forwarded (forwardWhileCurrent). `parent`: the layer handle of the
 *  board a chart slot sits in: the slot's `state` is the parent's whenever the parent is not shown. */
export function createBoardVisibility({ layer = false, current = false, parent = null, kept = false } = {}) {
  const disposers = new Set()
  const listeners = new Set()   // feeds, gates, loops, nested handles: told in the change's own task
  const readers = new Set()     // useBoardHidden (React): told in the change's task, or after the paint of a QUIET one
  const nested = !!(parent && parent.layer && typeof parent.subscribe === 'function')
  let own = 'visible'
  let unParent = null
  const notify = (quiet = false) => {
    const info = { quiet }
    for (const cb of [...listeners]) { try { cb(info) } catch { /* a listener never stops the rest */ } }
    const tellReaders = () => { for (const cb of [...readers]) { try { cb() } catch { /* the same */ } } }
    if (quiet) afterPaint(tellReaders)
    else tellReaders()
  }
  // a nested handle follows its parent while anyone listens to it (a parent change it inherits is told on, as quiet as
  // the parent's was)
  const follow = () => {
    if (!nested || unParent || own === 'disposed') return
    unParent = parent.subscribe((info) => { if (own === 'visible') notify(!!info?.quiet) })
  }
  const unfollow = () => {
    if (unParent && !listeners.size && !readers.size) { const u = unParent; unParent = null; u() }
  }
  const effective = () => (nested && parent.state !== 'visible' ? parent.state : own)
  return {
    get state() { return effective() },
    /** This handle's own state, its parent's left out. */
    get ownState() { return own },
    /** The <Activity> mode (and its rails) writes the state directly: no one is told. */
    set state(v) { own = v },
    layer: !!layer || nested,
    current: !!current,
    /** (2026-11-30) the whole workspace is hidden behind another page (ChartsDeskHost's layer route keep), not this board
     *  behind another board: written by the workspace around its hide and show. What a board gives up for the board in
     *  front (a double buffer's shadow, useDoubleBuffer F2) it keeps while `away`: no other board is shown to need it, and
     *  the return then shows it as it was. */
    away: false,
    /** (Lane G) a workspace BOARD handle (kept boards are kept current: keptCurrentNow) */
    kept: !!kept && !nested,
    parent: nested ? parent : null,
    /** Change the state AND tell every reader (`useBoardHidden`, a parked frame loop). `{ quiet: true }`: the readers
     *  (`useBoardHidden`) are told after the next paint; everything else in this task. */
    set(next, { quiet = false } = {}) {
      if (own === next) return
      const was = effective()
      own = next
      if (effective() !== was) notify(quiet)
    },
    /** A quiet show or hide (the double-buffered row's flip): `set(next, { quiet: true })`. */
    flip(next) { this.set(next, { quiet: true }) },
    /** What follows the state in the change's own task (stable per handle). */
    subscribe: (cb) => {
      follow()
      listeners.add(cb)
      return () => { listeners.delete(cb); unfollow() }
    },
    /** The React readers' subscribe (useBoardHidden): told after the paint of a quiet change. */
    subscribeReaders: (cb) => {
      follow()
      readers.add(cb)
      return () => { readers.delete(cb); unfollow() }
    },
    /** What must run if the board is disposed while hidden (a chart kept through the hide). Returns the unregister. */
    onDispose(fn) {
      disposers.add(fn)
      return () => { disposers.delete(fn) }
    },
    /** The board goes for good: every registered teardown runs, once. A NESTED handle (a chart slot) then drops its
     *  listeners and readers and stops following its board (review of #2918, LOW 2): the board outlives its slots. */
    dispose() {
      own = 'disposed'
      for (const fn of [...disposers]) {
        disposers.delete(fn)
        try { fn() } catch { /* one teardown never stops the rest */ }
      }
      notify()
      if (nested) {
        listeners.clear()
        readers.clear()
        if (unParent) { const u = unParent; unParent = null; u() }
      }
    },
  }
}

/** Is the board this handle names being hidden by an <Activity> (its cleanups running now), not unmounted? */
export function boardIsHiding(vis) {
  return !!vis && !vis.layer && vis.state === 'hidden'
}

/** Is the board this handle names a LAYER that is not shown now (hidden, or disposed and about to unmount: its work
 *  paused)? Read when an interval, a poll or a key fires. */
export function boardHiddenNow(vis) {
  return !!vis && !!vis.layer && vis.state !== 'visible'
}

/**
 * (2026-12-11, review of #4762, LOW 1) Is the chart on this handle one NO MEMBER SEES: a hidden double-buffer layer or chart
 * slot, by its OWN state? The bar store lets the device's copy join a saved one only such charts hold (persist `_seen`).
 * ⛔ Never `boardHiddenNow` (the EFFECTIVE state): every chart on a hidden kept board, or an away workspace, would count as
 * unseen, a device read could replace the saved copy under that board's front chart, and the return could draw it as a
 * second paint. A BOARD's own handle (`kept`) is never unseen: a chart on it is its front chart.
 */
export function layerOwnHidden(vis) {
  return !!vis && !!vis.layer && !vis.kept && vis.ownState !== 'visible'
}

/** The pause gate of an adaptive frame loop on this board (adaptiveFrameLoop.js `gate`), or null (no layer handle). */
export function boardLoopGate(vis) {
  if (!vis || !vis.layer || typeof vis.subscribe !== 'function') return null
  return { paused: () => boardHiddenNow(vis), subscribe: vis.subscribe }
}

/** The LAYER handle of the board this component sits on, or null (no handle, or the <Activity> mode's). Stable per
 *  board: reading it never re-renders. */
export function useLayerBoard() {
  const vis = useContext(BoardVisibilityContext)
  return vis && vis.layer ? vis : null
}

/** Run `start` (it returns its own stop) while the layer board `vis` is shown: stopped at a hide, started again in the
 *  show's own task. No layer handle: started once, exactly as before. Returns the stop of it all. */
export function whileBoardShown(vis, start) {
  if (!vis) return start()
  let stop = null
  let done = false
  const halt = () => {
    if (stop) { const s = stop; stop = null; try { s() } catch { /* gone */ } }
  }
  const sync = () => {
    if (done) return
    if (boardHiddenNow(vis)) halt()
    else if (!stop) stop = start()
  }
  if (!boardHiddenNow(vis)) stop = start()
  const unVis = vis.subscribe(sync)
  return () => { done = true; unVis(); halt() }
}

/** The least time between two hidden re-renders of one feed of a CURRENT layer (outside its prompt window). */
export const HIDDEN_FEED_MIN_GAP_MS = 2000
/** ...and of a HOT layer's (`vis.hot`: the double buffer's first targets). */
export const HIDDEN_FEED_HOT_GAP_MS = 250
const _hiddenNow = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now())
const _hiddenFeed = { scheduled: 0, coalesced: 0, ran: 0, prompt: 0, flushed: 0, small: 0, press: 0, showSync: 0 }
try { if (typeof window !== 'undefined') window.__uctHiddenFeed = _hiddenFeed } catch { /* no window */ }
/** (rails, the rig) the hidden current layers' feed on this page: re-renders `scheduled` (rate limited), updates
 *  `coalesced` into a waiting one, slow ones `ran`, `prompt` ones run, and ones a press or the freshener `flushed`. */
export function hiddenFeedStats() { return { ..._hiddenFeed } }
export function __resetHiddenFeedForTests() { for (const k of Object.keys(_hiddenFeed)) _hiddenFeed[k] = 0 }

// ⭐⭐ (2026-12-13, the low-end rig: the pointerdown's hidden pre-render ran as ONE 127-269 ms task at ~6x CPU, and the click
// that followed ~100 ms after the press waited behind it) THE PRESS'S HIDDEN PRE-RENDER HAS A BUDGET. A mouse press on a row
// or a timeframe button draws the hidden layer for that row right after the press's paint (Watchlists onRowPress,
// useDoubleBuffer prepareTf), and a layer a press aimed (`pressUntil`) draws every store change at once, so the click finds
// it drawn and flips. That only pays when the draw is DONE by the release: press -> release is ~100 ms, the draw starts a
// frame after the press. Each such draw is timed (`timePressRender`); once the median of the last PRESS_RENDER_SAMPLES is
// over PRESS_RENDER_BUDGET_MS, the page stops drawing at the press (`pressPreRenderAllowed` false; the aimed layer's
// changes take the input-quiet rules) and the click is the NORMAL switch at once, never one that first waits for a draw.
// One press per PRESS_RENDER_REPROBE_MS still draws, to measure again (a page that was only busy comes back).
// What a resting mouse names (Watchlists onRowHoverRest) is drawn before the press as ever: that is the pre-target a slow
// PC keeps.
// (fast PC: the draw is ~20-35 ms, far under the budget: nothing changes)
/** The longest a press's hidden pre-render may take (median) before the page stops drawing at the press. */
export const PRESS_RENDER_BUDGET_MS = 100
/** How many recent pre-renders the median is taken over, and how many it needs. */
export const PRESS_RENDER_SAMPLES = 5
export const PRESS_RENDER_MIN_SAMPLES = 3
/** An over-budget page still draws at one press this often (a new sample). */
export const PRESS_RENDER_REPROBE_MS = 20000
/** A pre-render shorter than this drew nothing (the layer already held the row): no sample. */
export const PRESS_RENDER_NOOP_MS = 4
// ⭐⭐ (2026-12-13, the normal-PC sweep at 21-53% load: a click waited 117-439 ms behind the press's pre-render on 2-, 4- and
// 8-chart boards, while the median rule above never tripped: the page's typical draw is 20-35 ms) THE PRE-RENDER ALSO
// SCALES WITH THE BOARD AND THE PAGE'S LOAD. One press pre-renders the hidden layer of EVERY chart linked to the pressed
// row, in ONE task (the typed door re-targets them all inside one flushSync): 85-214 ms on a linked board of 4, 439 ms on 8,
// and the click (~100 ms after the press) waits for all of it. So a press draws nothing at the press, and the click is the
// normal switch at once, when either
//   - BIG BOARD: more than PRESS_RENDER_MAX_CHARTS shown double-buffered charts would draw it (`charts`, the caller's count:
//     Watchlists asks `pressChartsFor(centre)`, the charts useDoubleBuffer registers, on that symbol), or
//   - BUSY PAGE: a long animation frame (>= 50 ms, the browser's own long-frame line) ended within PRESS_BUSY_WINDOW_MS:
//     the draw would run on a main thread that is already late, where a single one runs 2-4x its median (KO: a 76 ms frame
//     ended at the press, then 117 ms of pre-render). `pageBusyNow`; the aimed layer's store changes (forwardWhileCurrent
//     `pressUntil`) take the input-quiet rules on a busy page too.
// Neither consumes the re-probe of an over-budget page. A miss is the normal switch, exactly as with no pre-render: never
// slower than that. What a resting mouse names (onRowHoverRest) is drawn before the press as ever.
/** The most shown double-buffered charts one press may pre-render (a board of more draws nothing at the press). */
export const PRESS_RENDER_MAX_CHARTS = 3
/** A long animation frame that ended this recently makes the page busy: a press then draws nothing. */
export const PRESS_BUSY_WINDOW_MS = 250
/** The long frame's line (the Long Animation Frames / Long Tasks APIs report from here). */
export const PRESS_BUSY_FRAME_MS = 50
const _pressRender = { samples: [], lastRun: -Infinity, ran: 0, skipped: 0, dropped: 0, overBudget: false, big: 0, busy: 0, longEnd: -Infinity }
try { if (typeof window !== 'undefined') window.__uctPressRender = _pressRender } catch { /* no window */ }
/** (rails, the rig) the press pre-renders on this page: `samples` (ms), `ran`, `skipped` (a press that drew nothing for the
 *  budget), `dropped` (an aimed layer's change left to the input-quiet rules), `overBudget`, `big` (a press that drew nothing
 *  for the board's size), `busy` (...for a long frame just before it), `longEnd` (when the newest long frame ended). */
export function pressRenderStats() { return { ..._pressRender, samples: _pressRender.samples.slice() } }
export function __resetPressRenderForTests() {
  _pressRender.samples.length = 0; _pressRender.lastRun = -Infinity
  _pressRender.ran = 0; _pressRender.skipped = 0; _pressRender.dropped = 0; _pressRender.overBudget = false
  _pressRender.big = 0; _pressRender.busy = 0; _pressRender.longEnd = -Infinity
}
/** Note a long frame (or task) that ended at `end` (the performance.now clock): the long-frame observer's, or a rail's. */
export function noteLongFrame(end) {
  if (Number.isFinite(end) && end > _pressRender.longEnd) _pressRender.longEnd = end
}
let _longObs = null
let _longObsTried = false
const _takeLong = (entries) => {
  for (const e of entries || []) {
    if (e && Number(e.duration) >= PRESS_BUSY_FRAME_MS) noteLongFrame(Number(e.startTime) + Number(e.duration))
  }
}
/** The page's long-frame clock (Long Animation Frames, else Long Tasks): started once, where the browser has one. */
function ensureLongFrameClock() {
  if (_longObsTried) return
  _longObsTried = true
  try {
    const PO = typeof PerformanceObserver === 'function' ? PerformanceObserver : null
    const types = PO && Array.isArray(PO.supportedEntryTypes) ? PO.supportedEntryTypes : []
    const type = types.includes('long-animation-frame') ? 'long-animation-frame' : types.includes('longtask') ? 'longtask' : null
    if (!type) return
    _longObs = new PO((list) => { try { _takeLong(list.getEntries()) } catch { /* a clock only */ } })
    _longObs.observe({ type, buffered: true })
  } catch { _longObs = null }
}
/** Did a long frame end within PRESS_BUSY_WINDOW_MS before `now` (performance.now)? Reads the entries not yet delivered. */
export function pageBusyNow(now = _hiddenNow()) {
  ensureLongFrameClock()
  try { if (_longObs && typeof _longObs.takeRecords === 'function') _takeLong(_longObs.takeRecords()) } catch { /* a clock only */ }
  const end = _pressRender.longEnd
  return Number.isFinite(end) && now - end < PRESS_BUSY_WINDOW_MS
}
// The charts a press can pre-render (useDoubleBuffer registers each double-buffered chart while it holds a shadow): `read()`
// gives the symbol its front shows while it is on a shown board, else null.
const _pressCharts = new Set()
/** Register a chart a press can pre-render. Returns the unregister. */
export function registerPressChart(read) {
  if (typeof read !== 'function') return () => {}
  ensureLongFrameClock()
  _pressCharts.add(read)
  return () => { _pressCharts.delete(read) }
}
/** How many registered charts show `center` now (null: every shown one): the hidden layers one press on that row's list
 *  would draw. */
export function pressChartsFor(center = null) {
  const c = center == null ? null : String(center).toUpperCase()
  let n = 0
  for (const read of _pressCharts) {
    let s = null
    try { s = read() } catch { s = null }
    if (s && (c == null || String(s).toUpperCase() === c)) n += 1
  }
  return n
}
/** Note one hidden pre-render's cost, ms (it ran now: the re-probe clock starts again). */
export function notePressRenderCost(ms, now = _hiddenNow()) {
  if (!(Number.isFinite(ms) && ms >= PRESS_RENDER_NOOP_MS)) return
  if (now > _pressRender.lastRun) _pressRender.lastRun = now
  const s = _pressRender.samples
  s.push(Math.round(ms))
  if (s.length > PRESS_RENDER_SAMPLES) s.splice(0, s.length - PRESS_RENDER_SAMPLES)
  _pressRender.overBudget = pressRenderOverBudget()
}
/** Is this page's press pre-render over its budget (the median of its recent samples)? */
export function pressRenderOverBudget() {
  const s = _pressRender.samples
  if (s.length < PRESS_RENDER_MIN_SAMPLES) return false
  const sorted = s.slice().sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)] > PRESS_RENDER_BUDGET_MS
}
/** May a press draw the hidden layer now? False when it would draw more than PRESS_RENDER_MAX_CHARTS charts (`charts`) or
 *  the page is busy (pageBusyNow), and on an over-budget page, except one press per PRESS_RENDER_REPROBE_MS (counted as run
 *  when true, skipped when false; a big board or a busy page counts as `big` / `busy` and leaves the re-probe alone). */
export function pressPreRenderAllowed(now = _hiddenNow(), { charts = 1 } = {}) {
  if (Number.isFinite(charts) && charts > PRESS_RENDER_MAX_CHARTS) { _pressRender.big += 1; return false }
  if (pageBusyNow(now)) { _pressRender.busy += 1; return false }
  if (pressRenderOverBudget() && now - _pressRender.lastRun < PRESS_RENDER_REPROBE_MS) { _pressRender.skipped += 1; return false }
  _pressRender.lastRun = now
  _pressRender.ran += 1
  return true
}
/** Run a press's hidden pre-render `fn` (synchronous: wrap a React update in flushSync), timed. Returns its result. */
export function timePressRender(fn) {
  const t0 = _hiddenNow()
  try { return fn() } finally { notePressRenderCost(_hiddenNow() - t0) }
}

/** The bar store's BASE feed on a CURRENT layer (the double-buffered row): forwarded while the board is shown, as ever;
 *  while it is hidden forwarded TOO, coalesced into one call in an idle task (never in a key or input task), so the
 *  slot holds the current bars when it is flipped in; the show flushes a pending call in its own task. Any other handle:
 *  `forwardWhileShown`. Returns { cb, stop } like it. */
// ⚡ (2026-11-30, the smoothness sweep: this idle re-render ran as ONE 210-233 ms task) `idleNotify`: what the IDLE path
// calls instead of `notify` (useBarSnapshot: a state bump inside startTransition, so React renders the hidden layer as
// interruptible work and an input that arrives meanwhile is not held behind it). Everything that must land NOW stays
// `notify` (synchronous): the prompt pass of a retargeted layer, flushCurrentNow (a stale shadow brought current inside
// the press), and the show (`catchUp`): a flip that lands while the transition is pending renders the CURRENT snapshot
// in its own task, never the old frame.
// (#3753) `sameAsShown`: does the data the shown chart last rendered equal the store's now in everything that is NOT bars
// (useBarSnapshot: the snapshot's status fields)? Only with it, and only true, may a proved flip defer its catch-up.
// ⚡ (2026-12-04, the owner's board: row clicks refused 'stale' after the press had prepared the row; members' typed Enter:
// 249 'stale' refusals in one day) `smallFromShown`: is the store's change since the data the chart last rendered SMALL
// (useBarSnapshot: the same history, at most a few newest rows added or the newest rows re-stated)? A HOT hidden layer's
// small catch-up runs in a task of its own AT ONCE, never waiting for input quiet or its gap: the press that prepared the
// row (or the keystroke that named it) is followed ~100 ms later by the click (or the Enter), and an input-quiet wait
// (HIDDEN_QUIET_MS) left the layer one bar behind exactly then, so the click took a full switch instead of the flip.
// A small catch-up costs an append; anything larger keeps every rule above (input quiet, the gap).
// ⭐ (2026-12-11, the bar store lets the device's copy join a saved one only a hidden layer holds: persist `_seen`)
// `promptChange`: is the store's change since the data the chart last rendered one the layer must draw BEFORE the next press
// (useBarSnapshot: a saved copy turned the device's)? Such a change is run as a re-target's first pass (`promptUntil`): its
// own task once the page is input-quiet, never after the gap, so the press that follows finds the layer current and flips.
export function forwardWhileCurrent(vis, notify, catchUp = () => notify(), { idleNotify = null, sameAsShown = null, smallFromShown = null, promptChange = null } = {}) {
  if (!vis || !vis.current) return forwardWhileShown(vis, notify, catchUp)
  let cancel = null
  // when this feed's last RATE-LIMITED re-render started. ⛔ (review of #3744, F3) a prompt run and a press's flush do
  // not stamp it: the first update after a re-target or a freshen is not made to wait a gap it did not cause
  let lastRun = -Infinity
  let slow = false          // the waiting re-render is a rate-limited one (not a prompt one)
  let dueAt = 0             // when the waiting rate-limited re-render is due
  // (review of #3052, G1) on a KEPT board the hidden re-render rides the board's ONE coalesced, input-quiet catch-up task
  const keptRun = () => { cancel = null; if (vis.state !== 'disposed' && boardHiddenNow(vis)) notify() }
  // (2026-11-28, the 'stale' refusal) a pending hidden re-render can be run NOW, in the caller's task (flushCurrentNow)
  const runNow = () => {
    if (!cancel) return
    cancel(); cancel = null
    _hiddenFeed.flushed += 1
    if (vis.state !== 'disposed') notify()
  }
  const pending = () => { let set = _pendingCurrent.get(vis); if (!set) { set = new Set(); _pendingCurrent.set(vis, set) } return set }
  const cb = (...args) => {
    // (review of #2918, LOW 1) a disposed slot (still mounted, about to go) schedules no idle re-render
    if (vis.state === 'disposed') return
    if (!boardHiddenNow(vis)) { notify(...args); return }
    let promptNow = Number.isFinite(vis.promptUntil) && _hiddenNow() < vis.promptUntil
    if (!promptNow && typeof promptChange === 'function') { try { promptNow = promptChange() === true } catch { promptNow = false } }
    let smallNow = false
    if (vis.hot === true && typeof smallFromShown === 'function' && !awayNow(vis) && !keptCurrentNow(vis)) {
      try { smallNow = smallFromShown() === true } catch { smallNow = false }
    }
    // ⚡ (2026-12-04) the layer a press / rest / typed name just aimed (useDoubleBuffer `pressUntil`): ANY change, at once
    let pressNow = Number.isFinite(vis.pressUntil) && _hiddenNow() < vis.pressUntil && !awayNow(vis) && !keptCurrentNow(vis)
    // ⛔ (2026-12-13, PRESS_RENDER_BUDGET_MS) ...unless this page's press draws are over budget: the change takes the rules
    // below (input quiet), and the click is the normal switch, never one that waits for this draw first
    // ...nor on a BUSY page (a long frame just ended, pageBusyNow): the draw would land on a late main thread, in front of
    // the click
    if (pressNow && (pressRenderOverBudget() || pageBusyNow())) { pressNow = false; _pressRender.dropped += 1 }
    // (a small or press-target catch-up does not wait behind a rate-limited re-render already waiting: it replaces it)
    if (cancel && slow && (smallNow || pressNow)) { cancel(); cancel = null }
    // (a layer re-targeted while a rate-limited re-render waits is PROMPT from here: its wait is dropped for the prompt one)
    // ...and one that became HOT while it waits out the long gap takes the short one
    if (cancel && slow && !awayNow(vis) && !keptCurrentNow(vis)
      && (promptNow || (vis.hot === true && dueAt - _hiddenNow() > HIDDEN_FEED_HOT_GAP_MS))) { cancel(); cancel = null }
    if (cancel) { _hiddenFeed.coalesced += 1; return }
    // the workspace away: no hidden re-render at all; marked pending, so the show catches it up in its own task
    if (awayNow(vis)) { cancel = () => {}; return }
    if (keptCurrentNow(vis)) { cancel = queueKeptCatchUp(vis, keptRun); return }
    // ⭐ (lane C, typed Enter 'shadow-unreported') A HIDDEN LAYER'S FIRST PASS OF A NEW ROW IS NOT LEFT FOR IDLE TIME. The
    // double buffer sets `vis.promptUntil` when it retargets the layer (a new symbol or timeframe) and clears it when that
    // layer's chart reports: until then, the feed re-renders in its OWN task (setTimeout 0: never inside a key or input
    // task), so the chart has drawn the row by the next key; a member typing leaves no idle period for 500 ms. Every later
    // update stays idle-deferred, as before. Either way it is registered as pending, so flushCurrentNow can run it now.
    const prompt = promptNow
    const run = () => { cancel = null; pending().delete(runNow); _hiddenFeed.prompt += 1; if (vis.state !== 'disposed') notify() }
    // ⛔ (review of #3482, F1) A TRANSITION IS PENDING UNTIL IT COMMITS: `idleNotify` only SCHEDULES the render, so the entry
    // stays pending (`cancel` set, `runNow` registered) until it reports its commit (`settle`). Until then a flush
    // (flushCurrentNow) and the show (catchUp) still run `notify` synchronously: a flip in that window renders the current
    // snapshot in its own task, never the hidden layer's last committed frame.
    const runIdle = () => {
      lastRun = _hiddenNow()
      _hiddenFeed.ran += 1
      if (vis.state === 'disposed' || !idleNotify) { cancel = null; pending().delete(runNow); if (vis.state !== 'disposed') notify(); return }
      let settled = false
      const forget = () => { settled = true; pending().delete(runNow) }
      cancel = forget
      idleNotify(() => { if (settled) return; settled = true; if (cancel === forget) cancel = null; pending().delete(runNow) })
    }
    let taskCancel
    // (2026-11-29) ...and never in front of a press (whenInputQuiet)
    if (pressNow) {
      // the click (or the Enter) is ~100 ms away: rendered NOW in a task of its own (never in the feed's call, never behind
      // input quiet), synchronously, so its report is the store's before the press is decided. Only the aimed layers.
      // ⚡ (2026-12-04, the owner's board: typing M-R-V-L, each letter that named a real ticker re-aimed the layer, and its
      // setTimeout-0 pass, 55-125 ms, ran BEFORE the letter's own frame: keys of 176 and 360 ms) ...AFTER THE INPUT'S FRAME
      // IS PAINTED (utils/afterPaint: the next frame, then a task), still synchronous and still long before the click or the
      // Enter. A hidden page draws no frames: a task of its own, as before.
      slow = false
      // (PRESS_RENDER_BUDGET_MS) timed to the end of the task's microtasks: React renders a store's change there
      const go = () => {
        cancel = null; pending().delete(runNow); lastRun = _hiddenNow(); _hiddenFeed.press += 1
        if (vis.state === 'disposed') return
        const t0 = _hiddenNow()
        notify()
        queueMicrotask(() => notePressRenderCost(_hiddenNow() - t0))
      }
      if (typeof document !== 'undefined' && document.hidden === true) { const t = setTimeout(go, 0); taskCancel = () => clearTimeout(t) }
      else taskCancel = afterPaintCancelable(go)
    } else if (prompt) { slow = false; taskCancel = whenInputQuiet(run) }
    else if (smallNow) {
      // ⛔ (review of #3843) AN INTERRUPTIBLE RENDER, NOT A SYNCHRONOUS ONE: every hot layer takes this path on a small
      // change (a bar closing at the minute is one for each of them at once), and a plain notify() rendered each in the
      // sync lane, ahead of any key queued behind it. It is the rate-limited path's own transition (`runIdle`: pending
      // until it commits), started at once instead of after input quiet and the gap.
      slow = false
      const t = setTimeout(() => { _hiddenFeed.small += 1; runIdle() }, 0)
      taskCancel = () => clearTimeout(t)
    } else {
      // ⭐⭐ (2026-12-02, the owner's board at rest: idle 1% of the time, long frames 761 ms of every second, 150 hidden
      // canvases) A HIDDEN LAYER'S RE-RENDER IS RATE LIMITED, AND NEVER WAITS FOR IDLE TIME. It was asked of an idle
      // callback with a 500 ms timeout: a board that is never idle ran it AT the timeout, in whatever frame that was,
      // for every hidden layer, about twice a second each. Now: at most one per gap per feed, in an input-quiet task
      // (never in front of a press), as a transition (`idleNotify`). The first update after a gap runs at once (a
      // member who rests finds the layers current); the ones inside the gap wait for its end, as ONE.
      // (review of #3744, F1 + F2) THE GAP IS SHORT FOR A HOT LAYER (`vis.hot`, set by the double buffer: the layers
      // holding its first targets, the ones a press most likely takes): HIDDEN_FEED_HOT_GAP_MS, so such a layer is
      // behind the store for about as long as an input-quiet task takes; every other layer: HIDDEN_FEED_MIN_GAP_MS.
      // ⛔ NOTHING IS LOST AND NO FLIP SHOWS OLDER BARS: the waiting re-render is registered (`pending`) from the
      // update on, so a press that finds the layer behind runs it in its own task (flushCurrentNow, the freshener),
      // and the show catches it up (`catchUp`), exactly as with the idle wait before: before its first paint, except after
      // a flip that PROVED the shown data current (the bars and `sameAsShown`, below), where it runs after the paint and
      // once the page is input-quiet (the frame shown is already the store's of now).
      slow = true
      _hiddenFeed.scheduled += 1
      const wait = Math.max(0, lastRun + (vis.hot === true ? HIDDEN_FEED_HOT_GAP_MS : HIDDEN_FEED_MIN_GAP_MS) - _hiddenNow())
      dueAt = _hiddenNow() + wait
      if (wait <= 0) taskCancel = whenInputQuiet(runIdle)
      else {
        let inner = null
        const t = setTimeout(() => { inner = whenInputQuiet(runIdle) }, wait)
        taskCancel = () => { clearTimeout(t); if (inner) inner() }
      }
    }
    cancel = () => { taskCancel(); pending().delete(runNow) }
    pending().add(runNow)
  }
  // ⭐ (2026-12-02, rig A/B: flipped presses 28-33 -> 47-77 ms p50 at 4x) A FLIP THAT PROVED THE SHOWN DATA CURRENT
  // CATCHES IT UP AFTER THE PAINT. Two proofs, both required:
  //   - THE BARS: the double buffer flips only when the bars the layer's chart DREW are the store's of now (the same array,
  //     or the same bars in another array: doubleBuffer.flipDecision, re-checked in the flip's commit), and marks that
  //     show `vis.showsCurrent`;
  //   - EVERYTHING ELSE: the bars are not all a chart renders from its snapshot (the forming flag of the newest bar, the
  //     tail / verified / complete marks, the error and status, the device-copy flag: the strategy and indicator
  //     context, the header's readouts). `sameAsShown()` (the caller's, useBarSnapshot) says the snapshot the chart last
  //     committed equals the store's now in those too. Absent, or false: the catch-up runs at once, in the show's task.
  // With both, a waiting re-render would re-render the shown chart and set its whole series again with what it already
  // draws, inside the key's task: it runs once the frame is painted and input is quiet instead (whenInputQuiet's cap
  // bounds the wait). Any store change after the flip reaches the shown chart at once (`cb` below drops the deferred
  // one). A layer hidden again before it ran takes it back as a hidden re-render (pending, like any other:
  // flushCurrentNow and the next show find it); a layer still shown keeps it. `deferring()`: a render that comes anyway
  // meanwhile (the idle transition queued before the show) may render what the chart already draws (useBarSnapshot).
  let deferred = null
  const dropDeferred = () => { if (deferred) { const d = deferred; deferred = null; d() } }
  const deferCatchUp = () => {
    let live = true
    let quiet = null
    const cancel = () => { live = false; if (quiet) quiet() }
    deferred = cancel
    afterPaint(() => {
      if (!live) return
      quiet = whenInputQuiet(() => {
        if (!live) return
        live = false
        if (deferred === cancel) deferred = null
        if (vis.state === 'visible') catchUp()
      }, { sync: true })
    })
  }
  const unVis = vis.subscribe(() => {
    if (vis.state === 'disposed') { dropDeferred(); if (cancel) { cancel(); cancel = null } return }
    if (vis.state !== 'visible') {
      // hidden again with its catch-up still deferred: it waits as a hidden re-render
      if (deferred) { dropDeferred(); cb() }
      return
    }
    if (!cancel) return
    cancel(); cancel = null
    let same = false
    // ⚡ (2026-12-04) a TAIL flip (useDoubleBuffer: the shown layer drew the store's bars but the developing one): its
    // catch-up applies only that bar, after the paint; the developing bar's live channel paints it meanwhile
    if (vis.showsCurrent === 'tail') { deferCatchUp(); return }
    if (vis.showsCurrent === true && typeof sameAsShown === 'function') { try { same = sameAsShown() === true } catch { same = false } }
    if (same) { deferCatchUp(); return }
    // (2026-12-13, diagnostics: the rig reads it beside a slow flip's handler time) a show that catches up IN its own task
    _hiddenFeed.showSync += 1
    catchUp()
  })
  const forward = cb
  return {
    cb: (...args) => { if (deferred && !boardHiddenNow(vis)) dropDeferred(); forward(...args) },
    stop: () => { unVis(); dropDeferred(); if (cancel) { cancel(); cancel = null } },
    deferring: () => deferred !== null,
  }
}

// ⭐ (2026-11-28, the cloud sweep's 'stale' refusals: MEM50 NXJ 137 ms, ASH 45 ms) the hidden re-renders a CURRENT layer
// has waiting for idle time, by layer handle (forwardWhileCurrent registers them while they wait)
const _pendingCurrent = new WeakMap()
// ⛔ (2026-11-28, review of #3141, F1) A SYNCHRONOUS PASS (the freshener's): the press brings a stale shadow current inside
// flushSync and decides AT ONCE on its report, so that pass must apply every series and report in it. While one runs, a
// hidden layer's full pass is NOT split (StockChart updateChart `_split`).
let _syncPass = 0
/** Run `fn` as a synchronous pass (nested: counted); returns its result. */
export function runSyncPass(fn) {
  _syncPass += 1
  try { return fn() } finally { _syncPass -= 1 }
}
/** Is a synchronous pass running now? */
export function syncPassRunning() { return _syncPass > 0 }

/** Does the current layer `vis` have a hidden re-render waiting for idle time (or a split pass still applying: StockChart)? */
export function hasPendingCurrent(vis) { return !!vis && (_pendingCurrent.get(vis)?.size || 0) > 0 }
/** (2026-12-02) Register other waiting work of the layer `vis` (StockChart: a hidden full pass split across tasks, whose
 *  report comes after its last series): `fn` runs it now. Returns the removal (call it when the work is done or dropped). */
export function addPendingCurrent(vis, fn) {
  if (!vis || typeof fn !== 'function') return () => {}
  let set = _pendingCurrent.get(vis)
  if (!set) { set = new Set(); _pendingCurrent.set(vis, set) }
  set.add(fn)
  return () => { set.delete(fn) }
}
/** Run the current layer's waiting hidden re-renders NOW, in the caller's task (wrap it in flushSync to have React
 *  commit them before it returns). Returns how many ran. */
export function flushCurrentNow(vis) {
  const set = vis ? _pendingCurrent.get(vis) : null
  if (!set || !set.size) return 0
  const fns = [...set]
  let n = 0
  // (an entry taken away by an earlier one, a split a newer pass cancelled, is not run)
  for (const fn of fns) { if (!set.has(fn)) continue; try { fn(); n++ } catch { /* one feed never stops the others */ } }
  return n
}

/** (2026-11-30, #3513's merge check: a kept 1m board drew 33,645-59,746 canvas calls in 150 s away, A/B 46540180060) Is this
 *  layer on a board hidden because the whole WORKSPACE is away (ChartsDeskHost's layer route keep: `vis.away`, or its
 *  board's)? Then nothing of it re-renders or paints while away, not even the kept-current idle catch-up: its bar store keys
 *  stay subscribed and fed (their tail polls and stream go on), and the show catches every feed up in its own task, before
 *  its first paint, so the return shows the current bars. */
export function awayNow(vis) {
  for (let v = vis; v; v = v.parent) if (v.away === true) return true
  return false
}

/** The longest a kept-current board's opted-in feed waits for its idle catch-up (about once a second). */
export const KEPT_IDLE_CATCHUP_MS = 1000

/** Is this layer hidden ONLY because it is (on) a kept CURRENT board: a current board handle that is hidden, or a
 *  nested slot shown in its own right whose board is one? */
export function keptCurrentNow(vis) {
  if (!vis || !vis.layer) return false
  if (awayNow(vis)) return false
  if (vis.parent) return vis.ownState === 'visible' && keptCurrentNow(vis.parent)
  return !!vis.kept && !!vis.current && vis.state === 'hidden'
}

/** (review of #3052, G2) no kept board's catch-up runs within this long of a key, pointer or wheel press on the page. */
export const KEPT_QUIET_MS = 500
let _lastInput = -Infinity
let _inputClock = false
function ensureInputClock() {
  if (_inputClock || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
  _inputClock = true
  const note = () => { _lastInput = Date.now() }
  // keys through the shortcut registry (a declared every-key observer: TERM-063 counts raw key listeners)
  try { registerShortcuts({ 'board.keptQuietClock': note }) } catch { /* registered already: one clock per page */ }
  const o = { capture: true, passive: true }
  window.addEventListener('pointerdown', note, o)
  window.addEventListener('wheel', note, o)
}
/** Note a press by hand (the workspace's own switch, a test). */
export function noteBoardInput(at = Date.now()) { _lastInput = at }
/** How long ago the page's last key, pointer or wheel press was (the same clock; Infinity before the first). */
export function msSinceBoardInput(now = Date.now()) { ensureInputClock(); return _lastInput > now ? 0 : now - _lastInput }

// ⭐⭐ (2026-11-29, cloud profile 46219051597: after every flip a 50-110 ms task, the hidden layer's first pass of the row
// ahead, its candles one atomic ~11k-row setData) A HIDDEN LAYER'S FULL PASS NEVER STARTS IN FRONT OF A PRESS. It starts
// only once no press is waiting (navigator.scheduling.isInputPending, where the browser has it) and the last key, pointer
// or wheel press is HIDDEN_QUIET_MS old: a member pressing again 60-220 ms after a flip finds the main thread free and
// takes the normal switch, instead of waiting behind the next row's draw. A member who pauses gets the row ahead drawn
// before the next press as before. Held input (a key repeat) holds it at most HIDDEN_GATE_MAX_MS.
/** How long after a press a hidden layer's full pass waits to start. */
// (2026-12-03, real members: 58 of 350 arrow presses refused 'shadow-unreported', the next press before the row ahead
// was drawn) 120, was 220: a quick walker's next arrow goes TO the row being drawn, so waiting out the rest of its pass
// and flipping beats the full switch it took when the pass had not started (rig A/B --arrow-gap=150).
export const HIDDEN_QUIET_MS = 120
// ⛔ MEASUREMENT ONLY (2026-12-04; the same rule as doubleBuffer's `uct.maxShadows.measure`): localStorage
// `uct.hiddenQuiet.measure` = 0..220 sets the wait for THIS browser, read once per page load, so one production build
// can be walked at several waits (production clocks, 0.3 s per row: the row ahead reported 7-21 ms before the next press).
// No member surface writes the key; anything else, or no key, is HIDDEN_QUIET_MS.
export const HIDDEN_QUIET_MEASURE_KEY = 'uct.hiddenQuiet.measure'
let _quietMs = null
/** The wait in force on this page. */
export function hiddenQuietMs() {
  if (_quietMs === null) {
    _quietMs = HIDDEN_QUIET_MS
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(HIDDEN_QUIET_MEASURE_KEY) : null
      const v = raw == null || raw === '' ? NaN : Number(raw)
      if (Number.isInteger(v) && v >= 0 && v <= 220) _quietMs = v
    } catch { /* storage refused: the default */ }
  }
  return _quietMs
}
/** Tests: re-read the wait. */
export function __resetHiddenQuietForTests() { _quietMs = null }
/** The longest continuous input holds a hidden pass back. */
export const HIDDEN_GATE_MAX_MS = 2000
const _inputPending = () => {
  try { return !!globalThis.navigator?.scheduling?.isInputPending?.() } catch { return false }
}
const _gateStats = { held: 0 }
/** (rails, the rig) how many hidden passes the input gate held back on this page */
export function inputGateStats() { return { ..._gateStats } }
/**
 * Run `fn` once the page is input-quiet (no press waiting, the last one HIDDEN_QUIET_MS old), in a task of its own; with
 * `sync` (the caller is already in a task of its own, after a paint) at once when it is quiet now. Returns the cancel.
 */
// (review of #3191) the HIDDEN_GATE_MAX_MS cap is MONOTONIC: the hold's elapsed time adds only forward steps of the clock
// between its checks, so a wall clock set back mid-hold never extends it
export function whenInputQuiet(fn, { sync = false } = {}) {
  ensureInputClock()
  let last = Date.now()
  let held = 0
  let timer = null
  let live = true
  let heldOnce = false
  const check = () => {
    timer = null
    if (!live) return
    const now = Date.now()
    held += Math.max(0, now - last)
    last = now
    const quietMs = hiddenQuietMs()
    if (_lastInput > now) _lastInput = now - quietMs   // (a clock set back: the press is not in the future)
    const left = _lastInput + quietMs - now
    if ((left > 0 || _inputPending()) && held < HIDDEN_GATE_MAX_MS) {
      if (!heldOnce) { heldOnce = true; _gateStats.held++ }
      timer = setTimeout(check, Math.max(0, Math.min(left, quietMs)))
      return
    }
    live = false
    fn()
  }
  if (sync) check()
  else timer = setTimeout(check, 0)
  return () => { live = false; if (timer != null) clearTimeout(timer); timer = null }
}
const _boardQueues = new WeakMap()
const _stats = { batches: 0, runs: 0, deferredInput: 0 }
/** What the kept boards' catch-up did on this page: batches (one per board per run), feed runs, deferrals for input. */
export function keptCatchUpStats() { return { ..._stats } }
export function __resetKeptCatchUpForTests() { _lastInput = -Infinity; _stats.batches = 0; _stats.runs = 0; _stats.deferredInput = 0 }
function idleNoTimeout(fn) {
  // (review of #3052, G2) NO timeout: a kept board's catch-up never forces itself into a busy frame
  if (typeof requestIdleCallback === 'function') {
    const id = requestIdleCallback(fn)
    return () => { try { cancelIdleCallback(id) } catch { /* gone */ } }
  }
  const t = setTimeout(fn, 0)
  return () => clearTimeout(t)
}
/**
 * ⭐ (review of #3052, G1 + G2) A KEPT board's hidden catch-ups, COALESCED: every feed on the board (its handle, or a
 * nested slot's parent) queues its run here, and the board runs them all in ONE idle task, at most once per
 * KEPT_IDLE_CATCHUP_MS, never within KEPT_QUIET_MS of a press, in an idle callback with no timeout. The show's own
 * synchronous catch-up is unchanged (each feed's subscribe). Returns the feed's cancel.
 */
export function queueKeptCatchUp(vis, fn) {
  ensureInputClock()
  const board = vis.parent || vis
  let q = _boardQueues.get(board)
  if (!q) {
    q = { fns: new Set(), timer: null, cancelIdle: null, last: 0 }
    _boardQueues.set(board, q)
    board.subscribe(() => {
      // shown or disposed: nothing is left for the idle task (the show catches up in its own task)
      if (board.state === 'hidden') return
      if (q.timer != null) { clearTimeout(q.timer); q.timer = null }
      if (q.cancelIdle) { q.cancelIdle(); q.cancelIdle = null }
      q.fns.clear()
    })
  }
  q.fns.add(fn)
  const arm = (ms) => {
    q.timer = setTimeout(() => {
      q.timer = null
      q.cancelIdle = idleNoTimeout(() => {
        q.cancelIdle = null
        const quietLeft = _lastInput + KEPT_QUIET_MS - Date.now()
        if (quietLeft > 0) { _stats.deferredInput++; arm(quietLeft); return }
        const fns = [...q.fns]
        q.fns.clear()
        q.last = Date.now()
        if (!fns.length) return
        _stats.batches++
        for (const f of fns) { _stats.runs++; try { f() } catch { /* one feed never stops the board's others */ } }
      })
    }, Math.max(0, ms))
  }
  if (q.timer == null && !q.cancelIdle) arm(Math.max(q.last + KEPT_IDLE_CATCHUP_MS - Date.now(), _lastInput + KEPT_QUIET_MS - Date.now(), 0))
  return () => { q.fns.delete(fn) }
}

/** A chart slot's own layer handle inside the board this component sits on (nested: hidden whenever the board is),
 *  made once; `{ current }` as createBoardVisibility. Provide it with BoardVisibilityContext.Provider. */
export function useNestedBoardVisibility({ current = false } = {}) {
  const parent = useContext(BoardVisibilityContext)
  const [vis] = useState(() => createBoardVisibility({ layer: true, current, parent }))
  useEffect(() => () => { vis.dispose() }, [vis])
  return vis
}

/** A feed's callback for a component on the layer board `vis`: forwarded while the board is shown; while it is hidden
 *  (or disposed) the feed stays subscribed and the call is only NOTED, and the show runs `catchUp` (default: `notify`
 *  with no argument) once, synchronously in its own task, when anything was noted. No layer handle: `notify` itself.
 *  Returns { cb, stop }: subscribe the feed with `cb`, and call `stop` with the feed's own unsubscribe. */
export function forwardWhileShown(vis, notify, catchUp = () => notify(), { idle = false } = {}) {
  if (!vis) return { cb: notify, stop: () => {} }
  let missed = false
  let cancel = null
  // (Lane G; review of #3052, G1) `idle`: on a kept current board the catch-up rides the BOARD's one catch-up task, at
  // most once per KEPT_IDLE_CATCHUP_MS and never within KEPT_QUIET_MS of a press (queueKeptCatchUp)
  const run = () => {
    cancel = null
    if (!missed || !keptCurrentNow(vis)) return
    missed = false
    catchUp()
  }
  const idleCatchUp = () => {
    if (cancel) return
    cancel = queueKeptCatchUp(vis, run)
  }
  const cb = (...args) => {
    if (boardHiddenNow(vis)) {
      missed = true
      if (idle && keptCurrentNow(vis)) idleCatchUp()
      return
    }
    notify(...args)
  }
  const unVis = vis.subscribe(() => {
    if (vis.state !== 'visible') return
    if (cancel) { cancel(); cancel = null }
    if (!missed) return
    missed = false
    catchUp()
  })
  return { cb, stop: () => { unVis(); if (cancel) { cancel(); cancel = null } } }
}

const NO_SUBSCRIBE = () => () => {}
/** Is the board this component sits on a hidden layer? False with no board handle (everywhere else) and in the
 *  <Activity> mode. A change re-renders the reader. */
export function useBoardHidden() {
  const vis = useContext(BoardVisibilityContext)
  const layer = !!vis && !!vis.layer
  const sub = layer ? (vis.subscribeReaders || vis.subscribe) : NO_SUBSCRIBE
  return useSyncExternalStore(sub, () => layer && vis.state !== 'visible', () => false)
}
