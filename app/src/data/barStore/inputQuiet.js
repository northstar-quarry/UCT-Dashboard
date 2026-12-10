// app/src/data/barStore/inputQuiet.js
//
// ⚡ (2026-12-02, the /charts profile at 4x CPU, C:/uct-runs/tfprep/46714318726) WORK NOTHING WAITS ON RUNS IN INPUT-QUIET TIME.
// The device bar store's IndexedDB handlers were the long tasks of the press window: a warm's read of a stored series
// (2,624 ms of `onsuccess` self time over four sweeps on the per-chunk path alone, the worst single task 190 ms) and the
// save's read-merge-write (5,191 ms) landed wherever they landed, between a key and its frame included. Their cost is
// the structured clone of the stored rows, which no code of ours can shorten in place; what can be chosen is WHEN.
//
// The gate (the rule of network.lakeSeed's background join, #3710): work nothing waits on is held until the page has had
// no press and no text input for `quietMs`, `holdMaxMs` at most from when it asked. Held work is released ONE AT A TIME,
// oldest first: the next goes, in a task of its own, only when the one before it says its work is DONE (`ticket.done()`:
// its IndexedDB requests have answered), and the page's quiet is read again before each release. So a press during the
// drain holds the rest, and the reads a scan queued can never land their structured clones together in the next press
// (review of #3721, F3: releasing on a 0 ms timer paced the release, not the work).
// The bound is on the wait for quiet: work behind work still running waits for it (a ticket never returned is given up
// on after `holdMaxMs`, so nothing is held forever).
// ⛔ A HELD WAIT ENDS AT ONCE WHEN SOMETHING STARTS WAITING ON IT (`wake`): the gate never knows by itself who waits, so
// every door a display comes through calls it (persist.js lists them).
// A hidden page has no input to make room for, and its timers are throttled: nothing is held there.

/** Held work is released once the page has had no press or text input for this long (network TYPED_JOIN_QUIET_MS: the
 *  rail inputQuiet.test.js holds the two equal). */
export const INPUT_QUIET_MS = 220
/** ...and at the latest this long after it asked, however the member keeps pressing (network TYPED_JOIN_HOLD_MAX_MS). */
export const INPUT_QUIET_HOLD_MAX_MS = 2000

/**
 * @param {object} o
 * @param {() => number} o.lastInput   ms (the `now` clock) of the page's last press or text input; -Infinity: none
 * @param {() => number} [o.now]      the clock `lastInput` is read on, never another: the two are subtracted
 * @param {(fn:Function, ms:number)=>any} [o.setTimer]
 * @param {(h:any)=>void} [o.clearTimer]
 * @param {() => boolean} [o.hidden]   the page is hidden: nothing is held
 */
export function createQuietGate({
  lastInput, now = () => Date.now(), setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (h) => clearTimeout(h),
  hidden = () => false, quietMs = INPUT_QUIET_MS, holdMaxMs = INPUT_QUIET_HOLD_MAX_MS,
} = {}) {
  /** the work held, oldest first: { key, t0, resolve, done } */
  const queue = []
  let timer = null
  /** the released work still running: { at } (null: none). The next release waits for it. */
  let busy = null
  const stats = { held: 0, released: 0, woken: 0, bound: 0 }

  const _hidden = () => { try { return hidden() === true } catch { return false } }
  const _last = () => { try { const t = lastInput(); return typeof t === 'number' && !Number.isNaN(t) ? t : -Infinity } catch { return -Infinity } }
  /** ms of quiet still owed (<= 0: the page is quiet). */
  // (a press later than now: the PC's clock was set back under it, so nothing is known to wait for)
  const _owed = () => {
    if (_hidden()) return 0
    const last = _last(), t = now()
    return last > t ? 0 : last + quietMs - t
  }

  /** `paced`: the next release waits until this work is done (not a woken one: something waits on it, it just goes). */
  function _release(e, how, paced) {
    if (e.done) return
    e.done = true
    stats[how] += 1
    const mine = paced ? { at: now() } : null
    if (mine) busy = mine
    let returned = false
    e.resolve({
      how,
      /** The work this wait held is finished (idempotent). */
      done() {
        if (returned) return
        returned = true
        if (busy !== mine || !mine) return
        busy = null
        // the next one in a task of its own, the quiet read again then
        if (queue.length) { if (timer != null) clearTimer(timer); timer = setTimer(_pump, 0) }
      },
    })
  }
  function _pump() {
    if (timer != null) { clearTimer(timer); timer = null }
    while (queue.length && queue[0].done) queue.shift()
    if (!queue.length) return
    if (busy) {
      const wait = busy.at + holdMaxMs - now()
      if (wait > 0 && wait <= holdMaxMs) { timer = setTimer(_pump, wait); return }   // (longer: the clock was set back)
      busy = null                                   // never returned: given up on
    }
    const head = queue[0]
    const owed = _owed()
    const left = head.t0 + holdMaxMs - now()
    if (owed <= 0 || left <= 0 || left > holdMaxMs) {
      queue.shift()
      _release(head, owed <= 0 ? 'released' : 'bound', true)
      // the next one goes when this one is done (`done()` re-arms the pump); this timer is only the give-up
      if (queue.length) timer = setTimer(_pump, holdMaxMs)
      return
    }
    timer = setTimer(_pump, Math.max(1, Math.min(owed, left)))
  }

  return {
    /**
     * Hold work for `key` until input is quiet. Returns null when there is nothing to wait for (the page is quiet and
     * nothing is held or still running: the caller goes on in the same task, exactly as with no gate), else a promise
     * of a ticket { how, done() } that resolves when the work may run. `how`: 'released' (quiet), 'bound' (held
     * `holdMaxMs`), 'woken' (`wake`). ⛔ The caller calls `done()` when its work has finished: the next held work waits
     * for it.
     */
    hold(key) {
      if (!queue.length && !busy && _owed() <= 0) return null
      stats.held += 1
      return new Promise((resolve) => {
        queue.push({ key, t0: now(), resolve, done: false })
        if (timer == null) _pump()
      })
    },
    /** Something waits on `key`'s held work: it goes now. Returns how many waits ended. */
    wake(key) {
      let n = 0
      for (const e of queue) if (!e.done && e.key === key) { _release(e, 'woken', false); n++ }
      return n
    },
    /** Everything held goes now (the page is going away). */
    wakeAll() {
      let n = 0
      for (const e of queue) if (!e.done) { _release(e, 'woken', false); n++ }
      queue.length = 0
      busy = null
      if (timer != null) { clearTimer(timer); timer = null }
      return n
    },
    /** Is work held for `key`? */
    holds(key) { return queue.some((e) => !e.done && e.key === key) },
    size() { return queue.filter((e) => !e.done).length },
    stats() { return { ...stats, waiting: queue.filter((e) => !e.done).length } },
  }
}
