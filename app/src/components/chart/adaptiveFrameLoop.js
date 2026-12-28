// A per-frame measuring loop that stops spending frames when nothing is moving.
//
// WHY (measured 2026-11-10, desktop trace, 12 chart widgets): StockChart's chrome-placement loop
// re-armed `requestAnimationFrame` unconditionally, so every chart ran it ~44 times a second forever,
// each run reading pane heights, computed styles and element boxes (forced style and layout) even
// when the chart had not moved for an hour.
//
// HOW: `tick()` measures and returns a SIGNATURE of what it measured (any string), or `null` when the
// layout is still settling (a pending state update, a bar waiting to be revealed). While the
// signature keeps changing, or is null, the loop runs every frame, exactly as before. After
// `idleAfterFrames` identical signatures in a row it drops to one tick every `idleIntervalMs` (a
// safety pass that still catches anything no trigger reported; see IDLE_AFTER_FRAMES below). `wake()` (pointer, wheel, resize,
// crosshair, visible-range or data events) returns it to every-frame mode at once, so a divider drag
// tracks the pointer frame by frame.
//
// PAUSE (2026-11-27, the board keep-alive's layer mode, boardVisibility.js): an optional `gate`
// `{ paused(), subscribe(cb) }`. A run that finds it paused measures nothing and schedules nothing (the loop PARKS);
// the gate's change that un-pauses it runs the loop on the next frame, never synchronously, so the show of a hidden
// board pays no measuring pass in its own task. No gate: exactly as before.
//
// PREPARED WHILE HIDDEN (2026-11-29, the arrow profile 46324869901: StockChart's placement tick ran 13-17 ms inside the
// frame that showed EVERY arrow flip). A double-buffered chart is prepared on a hidden layer; its loop was parked there,
// so the first frame after the flip had to place its range bar and legends before it could paint. Now a parked loop's
// `wake()` (the hidden chart's data or view changed) runs ONE placement pass after a paint (`afterPaint`, never inside a
// frame or an input task), retried while the tick says it is still settling (null), up to PREPARE_TRIES. A loop so
// prepared, when its gate opens, takes its first pass AFTER the first painted frame: that frame already shows the
// placement the hidden pass made. A loop never prepared keeps the rule above (the next frame), so nothing is ever drawn
// unplaced.
//
// Timers are injected so every rule is unit-tested without a browser.
import { afterPaint as _afterPaint } from '../../utils/afterPaint'

export const PREPARE_TRIES = 4
// (review of #3339, F3) one hidden placement pass per loop at most this often: a live tape wakes hidden charts constantly
export const PREPARE_MIN_GAP_MS = 500
// (diagnostics) how often a loop shown by its gate took the prepared path (no measurement in the first frame) and how
// often it measured in the next frame; the speed rig reads them off window.__uctFrameLoop per pass
const _flStats = { preparedShows: 0, plainShows: 0 }
export function frameLoopStats() { return _flStats }
try { if (typeof window !== 'undefined') window.__uctFrameLoop = _flStats } catch { /* no window */ }

// ⭐ (2026-11-29, the wheel's late arrival, traced) A HOVER MUST NOT LEAVE A FRAME LOOP RUNNING. While a page keeps
// frames coming, Chromium aligns its input to them: the browser forwards a wheel at the next BeginFrame and the main
// thread dispatches it at the BeginMainFrame after that (1-2 frames before any page code; a still page takes it at
// once). Every pointer move on a chart woke its loops back to every frame, and they ran IDLE_AFTER_FRAMES identical
// frames before dropping to the timer (10 frames, ~170 ms after the cursor stopped, two chains per chart), so a wheel
// right after moving onto the chart waited for frames the chart was spending on measuring nothing new. Now:
//   * IDLE_AFTER_FRAMES is 2: a loop whose signature stood still for two frames goes to the timer at once;
//   * the loops share ONE requestAnimationFrame chain (`sharedRaf`): however many loops are awake, a frame carries one
//     request, run in the order they asked.
export const IDLE_AFTER_FRAMES = 2
export const IDLE_INTERVAL_MS = 250

// ── the shared frame chain ──
const _queue = new Map()   // id -> callback, in the order asked
let _chain = null          // the one pending requestAnimationFrame, or null
let _seq = 0
function _flush(t) {
  _chain = null
  const due = [..._queue.values()]
  _queue.clear()
  for (const fn of due) { try { fn(t) } catch { /* one loop never breaks another */ } }
}
/** One requestAnimationFrame for every loop that asks for the next frame (an id for `sharedCaf`). */
export function sharedRaf(fn) {
  const id = ++_seq
  _queue.set(id, fn)
  if (_chain == null) _chain = requestAnimationFrame(_flush)
  return id
}
/** Drop a `sharedRaf` request; the chain itself goes when nothing is left on it. */
export function sharedCaf(id) {
  _queue.delete(id)
  if (!_queue.size && _chain != null) { cancelAnimationFrame(_chain); _chain = null }
}
/** (tests) requests on the shared chain now */
export function _sharedPending() { return _queue.size }

export function createAdaptiveFrameLoop({
  tick,
  raf = sharedRaf,
  caf = sharedCaf,
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id),
  idleAfterFrames = IDLE_AFTER_FRAMES,
  idleIntervalMs = IDLE_INTERVAL_MS,
  gate = null,
  afterPaint = _afterPaint,
  now = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now()),
  docHidden = () => typeof document !== 'undefined' && document.hidden === true,
  // (review of #3339, R2) placing while hidden is OPT-IN: only a loop whose owner invalidates it on every commit (StockChart's
  // chrome placement) may be trusted across a flip; every other gated loop keeps the plain rule
  prepare: prepareOptIn = false,
}) {
  let frameId = null
  let timerId = null
  let lastSig
  let same = 0
  let idle = false
  let stopped = false
  let parked = false
  let unGate = null
  // an `inFrame` start whose first measurement has not run yet
  let firstPending = false
  // parked and placed: a hidden pass measured the current state (`prepared`); one is waiting (`preparing`)
  let prepared = false
  let preparing = false
  let prepGen = 0
  let lastPrepAt = -Infinity
  // (review F3) only a handle about to be shown is prepared (the double buffer's hidden slot: `gate.preparable()`)
  const mayPrepare = () => { if (!prepareOptIn) return false; try { return !!(gate && typeof gate.preparable === 'function' && gate.preparable()) } catch { return false } }
  // schedule the hidden placement passes (the gap rule: at most one per PREPARE_MIN_GAP_MS)
  const schedPrepare = () => {
    if (preparing || !mayPrepare() || docHidden()) return
    preparing = true
    const g = ++prepGen
    const go = () => { if (g === prepGen) prepare(PREPARE_TRIES, undefined) }
    const wait = lastPrepAt + PREPARE_MIN_GAP_MS - now()
    if (wait > 0) setTimer(() => afterPaint(go), wait)
    else afterPaint(go)
  }

  const clearPending = () => {
    if (frameId !== null) { caf(frameId); frameId = null }
    if (timerId !== null) { clearTimer(timerId); timerId = null }
  }
  const dropGate = () => {
    if (unGate) { try { unGate() } catch { /* gone */ } unGate = null }
  }
  // The gate changed: a parked loop that may run again measures on the NEXT frame (every frame until it settles).
  const onGate = () => {
    if (!parked || stopped) return
    let still = true
    try { still = !!gate.paused() } catch { still = false }
    if (still) return
    parked = false
    dropGate()
    same = 0
    idle = false
    clearPending()
    prepGen++; preparing = false
    if (prepared && !docHidden()) {
      // placed while hidden: the first painted frame already shows it; measure again only after that frame
      _flStats.preparedShows += 1
      prepared = false
      const g = prepGen
      afterPaint(() => { if (!stopped && !parked && g === prepGen && frameId === null && timerId === null) run() })
      return
    }
    _flStats.plainShows += 1
    prepared = false
    frameId = raf(run)
  }
  // a parked loop's one placement pass, after a paint (retried while the tick is still settling)
  const prepare = (tries, prevSig) => {
    if (stopped || !parked || docHidden()) { preparing = false; return }
    let sig = null
    try { sig = tick() } catch { sig = null }
    lastPrepAt = now()
    // (review F2) settled = the same non-null signature twice in a row, as the visible loop asks before it idles
    if (sig !== null && sig === prevSig) { preparing = false; lastSig = sig; prepared = true; return }
    if (tries > 1) {
      const g = prepGen
      afterPaint(() => { if (g === prepGen) prepare(tries - 1, sig) })
      return
    }
    preparing = false
    lastSig = sig
    prepared = false
  }

  const schedule = () => {
    if (stopped) return
    if (idle) timerId = setTimer(run, idleIntervalMs)
    else frameId = raf(run)
  }

  function run() {
    frameId = null
    timerId = null
    firstPending = false
    if (stopped) return
    let paused = false
    try { paused = !!gate?.paused() } catch { paused = false }
    if (paused) {
      // parked: nothing measured, nothing scheduled, until the gate lets it run again (onGate)
      parked = true
      prepared = false
      if (!unGate) unGate = gate.subscribe(onGate)
      return
    }
    let sig = null
    try { sig = tick() } catch { sig = null }
    if (sig !== null && sig === lastSig) {
      same++
      if (!idle && same >= idleAfterFrames) idle = true
    } else {
      same = 0
      // A change seen by the slow safety pass means something moved that no trigger reported:
      // go back to every frame until it settles again.
      idle = false
    }
    lastSig = sig
    schedule()
  }

  return {
    /**
     * Measure now, then keep measuring. `{ inFrame: true }`: the first measurement waits for the next frame
     * (`raf`, which runs before that frame paints) instead of running inside the caller. A caller inside a React
     * commit measured the freshly committed DOM there: its first layout read forced the whole style and layout in
     * the middle of the task, and its writes invalidated it again for the next effect's read. In the frame it reads
     * the layout the frame computes anyway, once.
     */
    start({ inFrame = false } = {}) {
      stopped = false
      clearPending()
      if (inFrame) { firstPending = true; frameId = raf(run) } else run()
    },
    /**
     * An `inFrame` start whose first measurement is still waiting: take it now, and say so (`true`). For a
     * ResizeObserver's delivery, which comes after this frame's layout and before its paint: a start made inside an
     * animation-frame callback (a `flushSync` from one) asked for the NEXT frame, and this keeps the first painted
     * frame placed. `false` (and nothing runs) once the first measurement has run, or after `stop()`.
     */
    runPendingStart() {
      if (stopped || !firstPending) return false
      clearPending()
      run()
      return true
    },
    /** Something may be moving: measure every frame again, starting with the next frame. */
    wake() {
      if (stopped) return
      if (parked) {
        // the hidden chart changed: its placement is stale until a pass after a paint places it again
        prepared = false
        schedPrepare()
        return
      }
      same = 0
      if (!idle && frameId !== null) return // already every frame
      idle = false
      clearPending()
      frameId = raf(run)
    },
    /**
     * ⚡ (2026-12-01, live open 46709388220: an idle 9-chart board's chrome loops measured every frame through the
     * session: each live tick's data change woke them back to every frame for IDLE_AFTER_FRAMES passes)
     * Something MAY have changed (a data change, which moves no size by itself): measure ONCE, in the next frame. A
     * changed signature (or a null one) goes back to every frame exactly as `wake()` does; an unchanged one stays on
     * the safety timer, so a stream of ticks costs one measurement each, not IDLE_AFTER_FRAMES. Every frame already: nothing.
     */
    nudge() {
      if (stopped || parked || !idle || frameId !== null) return
      clearPending()
      frameId = raf(run)
    },
    stop() {
      stopped = true
      parked = false
      prepared = false
      preparing = false
      prepGen++
      firstPending = false
      clearPending()
      dropGate()
    },
    isIdle: () => idle,
    /** (review of #3339, F1) the chart committed or swapped a series: a placement made while hidden is stale. */
    invalidate() {
      prepared = false
      // (review R1a) a hidden commit RE-ARMS: the chart is placed again after a paint (the gap rule), not left unplaced
      if (parked && !stopped) { if (preparing) { prepGen++; preparing = false } schedPrepare() }
    },
    /** (tests) a hidden placement is trusted now */
    isPrepared: () => prepared,
  }
}
