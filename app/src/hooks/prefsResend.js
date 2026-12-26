// app/src/hooks/prefsResend.js
//
// THE FAILED-SAVE RESEND, OFF THE FIRST OPEN (2026-12-26, bytes.notebook_first_open). The rule is usePreferences.js's
// ("A FAILED SAVE IS RESENT BY ITSELF, ON THE SAME CLOCK", above its `_failedWrites`); this file is only its clock: the one
// resend timer, the resend itself, bringing it forward when the member is back, and the pagehide keepalive send. It used
// to sit in usePreferences.js, which every page loads before it renders, for code that runs only once a save has failed.
//
// ⛔ ONE STATE, OWNED BY usePreferences.js. Nothing here keeps a record of its own: the failure records, the in-flight
// set, the held and refused keys, the queue and the POST are handed in (`io`), so a write that failed BEFORE this file
// loaded is in the same map and is resent by the first `schedule()`. Only the timer lives here.
// usePreferences.js loads this file at the first save of the session (a failure can only follow a save) and at any
// failure; until it is in, a failed save is recorded and waits, and the load's `schedule()` sends it.

/** `io`: usePreferences.js's internals (see its RESEND_IO). Returns `{ schedule, bringForward, pagehide, reset }`. */
export function createResender(io) {
  const { failed, inFlight, conflicted, adopting } = io
  let timer = null

  const resendable = (key, f) => f.retryable && (!f.givenUp || f.extraTry) && !inFlight.has(key)
    && !conflicted.has(key) && !adopting.has(key)

  /** (Re)arm the one resend timer for the earliest failed write due; none due ⇒ no timer. */
  function schedule() {
    if (timer) { clearTimeout(timer); timer = null }
    let due = Infinity
    for (const [key, f] of failed) if (resendable(key, f)) due = Math.min(due, f.retryAt)
    if (due === Infinity) return
    timer = setTimeout(run, Math.max(0, due - Date.now()))
  }

  /** Resend every failed write that is due, each through the key's queue and `postPref` (a normal save). */
  function run() {
    timer = null
    const now = Date.now()
    for (const [key, f] of [...failed]) {
      if (!resendable(key, f) || now < f.retryAt) continue
      if (f.op.stale()) { failed.delete(key); continue }
      f.extraTry = false
      inFlight.add(key)
      io.queueWrite(key, () => io.postPref(key, f.serialized, f.op, f)).then((r) => {
        if (f.op.stale()) return r
        inFlight.delete(key)
        // (review-6522 #2) a setting the throw path reverted on screen shows what was just saved, so it never flips "by
        // itself" at the next read (the board keeps its own state, and its cache value is this window's already)
        // ⛔ (review-6522 R2-4) only while the resent value is still the newest asked for the key, and only over the
        // reverted server value: a newer edit made while the resend was out (or a door's answer) is never overwritten
        if (r && r.ok && !r.stale && !r.merged && !io.boardKeys.includes(key) && io.isNewestIntent(key, f.serialized)) {
          const good = io.lastGoodAnswer()
          const reverted = io.serOf(good && typeof good === 'object' ? good[key] : undefined)
          io.mergeIntoPreferenceCache(key, f.serialized, f.op, { whenCacheIs: reverted })
        }
        // the record survived untouched (a resend refused before any request): it waits for its next turn
        if (failed.get(key) === f) f.retryAt = Math.max(f.retryAt, Date.now() + io.timing().base)
        schedule()
        return r
      }, () => {
        if (f.op.stale()) return
        inFlight.delete(key)
        schedule()
      })
    }
    schedule()
  }

  /** The member is back (the page visible again, or the network back): resend soon, once more even past the window. */
  function bringForward() {
    if (!failed.size) return
    const soon = Date.now() + io.timing().resume
    for (const f of failed.values()) {
      if (!f.retryable) continue
      // a 429's wait still stands (`retryAt` already holds it, and is only brought FORWARD here)
      if (f.givenUp) { f.extraTry = true; f.retryAt = Math.max(f.waitUntil || 0, soon) } else f.retryAt = Math.min(f.retryAt, Math.max(f.waitUntil || 0, soon))
    }
    schedule()
  }

  /** The page is going away: one last keepalive send of each failed write (the newest value, its own base). */
  function pagehide() {
    if (!failed.size || typeof fetch !== 'function') return
    let budget = io.keepaliveBudget
    const now = Date.now()
    for (const [key, f] of failed) {
      if (!f.retryable || conflicted.has(key) || adopting.has(key) || (f.waitUntil && now < f.waitUntil)) continue
      if (io.failureSuperseded(key, f)) continue
      const { body } = io.prefPostBody(key, f.serialized, f)
      const text = JSON.stringify(body)
      const bytes = typeof TextEncoder === 'function' ? new TextEncoder().encode(text).length : text.length * 3
      if (bytes > budget) continue
      budget -= bytes
      let p
      try {
        p = fetch(io.prefsUrl, { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: text })
      } catch { p = null }
      // (a page kept in the back-forward cache reads the answer: a confirmed save clears the record)
      if (p && typeof p.then === 'function') {
        p.then((res) => {
          if (f.op.stale()) return
          if (res && res.ok && failed.get(key) === f) io.clearFailedWrite(key)
        }, () => {
          if (f.op.stale()) return
        })
      }
    }
  }

  return { schedule, bringForward, pagehide, reset: () => { if (timer) clearTimeout(timer); timer = null } }
}
