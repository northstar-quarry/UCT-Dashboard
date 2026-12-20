// app/src/lib/urgentReplies.js
//
// ⭐ (2026-12-19, perf/typed-stale-prefix) THE MEMBER'S OWN DEVICE READS STILL WAITING FOR THEIR REPLIES. The device store's worker
// answers a read in under 1 ms; the reply then waits in the page's task queue behind whatever the page queued in front of it
// (client.opTimes `dl`: ~100 ms median on typed switches, PR #5441). The dateenter traces (#5524) named the task most often in
// front: the hidden layer's urgent re-target of a typed name (useDoubleBuffer, updateChart: 55-115 ms), issued in the same
// keystroke that sent the read. `afterUrgentReplies` lets such work wait until the urgent reads in flight have answered
// (bounded), then run in a task of its own: behind the reply, never ahead of it.
// The device client (data/deviceStore/client.js) counts its urgent reads in and out; a read that never answers is let go by
// its own timeout or the client's dispose. Never throws.

/** The longest work waits for the replies (ms): after this it runs whatever is still out. */
export const URGENT_REPLY_WAIT_MAX_MS = 150

let waiting = 0
const waiters = new Set()

function _wake() {
  if (waiting > 0 || !waiters.size) return
  const all = [...waiters]
  waiters.clear()
  for (const w of all) w()
}

/** An urgent read was sent: its reply is now awaited. Returns its release (idempotent). */
export function urgentReplySent() {
  waiting++
  let open = true
  return () => {
    if (!open) return
    open = false
    waiting = Math.max(0, waiting - 1)
    _wake()
  }
}

/** How many urgent reads wait for their replies now. */
export function urgentRepliesWaiting() { return waiting }

/**
 * Run `fn` once no urgent read waits for its reply: at once (in the caller's task, returns null) when none waits, else in a
 * task of its own after the last reply was handled, or after `maxMs` at the latest. Returns a cancel (idempotent) when it waits.
 */
export function afterUrgentReplies(fn, { maxMs = URGENT_REPLY_WAIT_MAX_MS, setTimer = (f, ms) => setTimeout(f, ms), clearTimer = (h) => clearTimeout(h) } = {}) {
  if (waiting <= 0) { fn(); return null }
  let live = true
  let bound = null
  let task = null
  const go = () => {
    if (!live || task != null) return
    waiters.delete(go)
    if (bound != null) { clearTimer(bound); bound = null }
    task = setTimer(() => { if (!live) return; live = false; try { fn() } catch { /* the caller's */ } }, 0)
  }
  waiters.add(go)
  bound = setTimer(() => { bound = null; go() }, maxMs)
  return () => {
    if (!live) return
    live = false
    waiters.delete(go)
    if (bound != null) { clearTimer(bound); bound = null }
    if (task != null) { clearTimer(task); task = null }
  }
}

/** @internal tests */
export function _resetUrgentReplies() { waiting = 0; waiters.clear() }
