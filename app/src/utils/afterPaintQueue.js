// app/src/utils/afterPaintQueue.js
//
// ⚡ (2026-12-22, cold-switch unit 2) WORK A PRESS'S PASSIVE PHASE STARTS THAT DRAWS NOTHING, RUN AFTER THE FRAME, IN THE
// ORDER IT WAS ASKED.
//
// A press on the shown chart commits in React's sync lane, so the passive effects of that commit run in the press's own
// task, before the browser paints the switch. Some of them change nothing on screen: the end of the old key's bar-store
// subscription (useBarSnapshot), the deeper-history ask of a daily chart (useBarSnapshotBars). `deferAfterPaint(fn)` moves
// such work to the first slot after the next frame (utils/afterPaint: a frame callback, then a zero timer), so the press's
// task ends at the paint.
//
// ⛔ ONE QUEUE, FIFO: the deferred work runs in the order the commit asked it (React runs a commit's effect cleanups before
// its new effects), in one task after the frame.
// ⛔ AT ONCE WHERE NO FRAME IS COMING (a hidden document: afterPaint runs its callback synchronously), exactly as before.
// ⛔ KILL SWITCH: localStorage `uct.afterPaintEffects.off` = '1' runs every caller's work in place, as before this change.
import { afterPaint } from './afterPaint'

export const AFTER_PAINT_EFFECTS_OFF_KEY = 'uct.afterPaintEffects.off'

/** Is the move of press work after the frame on? (localStorage `uct.afterPaintEffects.off` = '1' turns it off.) Read per call. */
export function afterPaintEffectsOn() {
  try { return !(typeof localStorage !== 'undefined' && localStorage.getItem(AFTER_PAINT_EFFECTS_OFF_KEY) === '1') } catch { return true }
}

const _queue = []
let _scheduled = false
const _stats = { queued: 0, ran: 0, cancelled: 0 }

function _flush() {
  _scheduled = false
  // (a callback that defers more work schedules its own flush: never inside this one)
  const items = _queue.splice(0)
  for (const it of items) {
    if (it.state !== 'waiting') continue
    it.state = 'ran'
    _stats.ran += 1
    try { it.fn() } catch { /* one item never stops the rest */ }
  }
}

/**
 * Run `fn` once, after the next frame, after every item deferred before it.
 * @param {() => void} fn
 * @returns {() => boolean} cancel: stops `fn` if it has not run yet, and says whether it was still waiting
 */
export function deferAfterPaint(fn) {
  const it = { fn, state: 'waiting' }
  _queue.push(it)
  _stats.queued += 1
  if (!_scheduled) { _scheduled = true; afterPaint(_flush) }
  return () => {
    if (it.state !== 'waiting') return false
    it.state = 'cancelled'
    _stats.cancelled += 1
    return true
  }
}

/** Items still waiting for the frame (tests, diagnostics). */
export function afterPaintPending() { return _queue.reduce((n, it) => n + (it.state === 'waiting' ? 1 : 0), 0) }
/** Counts since load: queued, ran, cancelled (a live object: read it, never write it). */
export function afterPaintQueueStats() { return _stats }
