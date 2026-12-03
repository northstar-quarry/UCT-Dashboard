// app/src/pages/charts/tfIdle.js
//
// ⭐ (2026-12-03, the timeframe press's after-paint task) THE ONE IDLE SLOT A TIMEFRAME PRESS'S FOLLOW-UP RENDERS SHARE.
//
// After a press has painted, two renders draw nothing new: the board taking the press into its layout (tfPressQueue.js;
// the chart already shows it, usePressedTf.js) and the components whose render reads the groups' timeframes
// (WorkspaceContext.useWorkspace: they warm the bars key the chart reads). Rig 47003790504 (owner board, 4x CPU): both
// ran in the after-paint timer, 72 ms a press. Here they run in the first idle period after it, together, as ONE batch of
// ordinary updates: one render, and only when nothing else (a key, a frame) waits.
//
// ⛔⛔ NEVER A TRANSITION. React renders every pending transition lane together (React 19: getHighestPriorityLanes
// answers all transition lanes for any one), so a transition started per press would join the double buffer's re-target
// (useDoubleBuffer's startRet) and hold its commit until this render was done too.
// ⛔ BOUNDED: an idle period may not come (a stream of frames during the session): `TF_IDLE_MAX_WAIT_MS` after the first
// request the batch runs anyway. A hidden document (no frames, slowed timers) runs it at once. Where there is no
// requestIdleCallback (Safari) the slot is the first one after the next paint (utils/afterPaint.js).
import { afterPaint } from '../../utils/afterPaint'

export const TF_IDLE_MAX_WAIT_MS = 250

const waiting = new Set()
let handle = null

function cancelSlot() {
  if (!handle) return
  const h = handle
  handle = null
  if (h.idle != null && typeof cancelIdleCallback === 'function') cancelIdleCallback(h.idle)
  if (h.paint) h.paint()
  clearTimeout(h.timer)
}

function runAll() {
  cancelSlot()
  const list = [...waiting]
  waiting.clear()
  for (const rec of list) {
    try { rec.fn() } catch (e) { setTimeout(() => { throw e }, 0) }   // one failing caller never drops the others
  }
}

/**
 * Run `fn` in the shared idle slot (with everything else asked for before it runs).
 * @returns {() => boolean} cancel: says whether `fn` was still waiting
 */
export function afterIdle(fn) {
  if (typeof document !== 'undefined' && document.hidden === true) {
    fn()
    return () => false
  }
  const rec = { fn }
  waiting.add(rec)
  if (!handle) {
    handle = { idle: null, paint: null, timer: setTimeout(runAll, TF_IDLE_MAX_WAIT_MS) }
    if (typeof requestIdleCallback === 'function') handle.idle = requestIdleCallback(runAll, { timeout: TF_IDLE_MAX_WAIT_MS })
    else handle.paint = afterPaint(runAll)
  }
  return () => {
    if (!waiting.delete(rec)) return false
    if (!waiting.size) cancelSlot()
    return true
  }
}
