// app/src/data/barStore/inputQuiet.js
//
// ⚡ (2026-12-02, the /charts profile at 4x CPU, C:/uct-runs/tfprep/46714318726) WORK NOTHING WAITS ON RUNS IN INPUT-QUIET TIME.
// The device bar store's IndexedDB handlers were the long tasks of the press window: a warm's read of a stored series
// (2,624 ms of `onsuccess` self time over four sweeps on the per-chunk path alone, the worst single task 190 ms) and the
// save's read-merge-write (5,191 ms) landed wherever they landed, between a key and its frame included. Their cost is
// the structured clone of the stored rows, which no code of ours can shorten in place; what can be chosen is WHEN.
//
// The gate (the rule of network.lakeSeed's background join, #3710): work nothing waits on is held until the page has had
// no press and no text input for `quietMs`, `holdMaxMs` at most from when it asked. Held work is released ONE PER TASK,
// oldest first, and the page's quiet is read again before each release: a press during the drain holds the rest, so the
// reads a scan queued never land together in the next press.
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
 * @param {() => number} [o.now]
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
  const stats = { held: 0, released: 0, woken: 0, bound: 0 }

  const _hidden = () => { try { return hidden() === true } catch { return false } }
  const _last = () => { try { const t = lastInput(); return typeof t === 'number' && !Number.isNaN(t) ? t : -Infinity } catch { return -Infinity } }
  /** ms of quiet still owed (<= 0: the page is quiet). */
  const _owed = () => (_hidden() ? 0 : _last() + quietMs - now())

  function _release(e, how) {
    if (e.done) return
    e.done = true
    stats[how] += 1
    e.resolve(how)
  }
  function _pump() {
    if (timer != null) { clearTimer(timer); timer = null }
    while (queue.length && queue[0].done) queue.shift()
    if (!queue.length) return
    const head = queue[0]
    const owed = _owed()
    const left = head.t0 + holdMaxMs - now()
    if (owed <= 0 || left <= 0) {
      queue.shift()
      _release(head, owed <= 0 ? 'released' : 'bound')
      // the next one in a task of its own, the quiet read again then
      if (queue.length) timer = setTimer(_pump, 0)
      return
    }
    timer = setTimer(_pump, Math.max(1, Math.min(owed, left)))
  }

  return {
    /**
     * Hold work for `key` until input is quiet. Returns null when there is nothing to wait for (the page is quiet and
     * nothing older is held: the caller goes on in the same task, exactly as with no gate), else a promise that
     * resolves when the work may run: 'released' (quiet), 'bound' (held `holdMaxMs`), 'woken' (`wake`).
     */
    hold(key) {
      if (!queue.length && _owed() <= 0) return null
      stats.held += 1
      return new Promise((resolve) => {
        queue.push({ key, t0: now(), resolve, done: false })
        if (timer == null) _pump()
      })
    },
    /** Something waits on `key`'s held work: it goes now. Returns how many waits ended. */
    wake(key) {
      let n = 0
      for (const e of queue) if (!e.done && e.key === key) { _release(e, 'woken'); n++ }
      return n
    },
    /** Everything held goes now (the page is going away). */
    wakeAll() {
      let n = 0
      for (const e of queue) if (!e.done) { _release(e, 'woken'); n++ }
      queue.length = 0
      if (timer != null) { clearTimer(timer); timer = null }
      return n
    },
    /** Is work held for `key`? */
    holds(key) { return queue.some((e) => !e.done && e.key === key) },
    size() { return queue.filter((e) => !e.done).length },
    stats() { return { ...stats, waiting: queue.filter((e) => !e.done).length } },
  }
}
