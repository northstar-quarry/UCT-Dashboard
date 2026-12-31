// app/src/lib/leftWork.js
//
// ⚡ (2026-12-30, the chart-speed sprint, "the page gets heavier with every ticker") WORK FOR A TICKER THE MEMBER HAS LEFT.
// Heap file of a slow PC after 75 clicks (4 charts, a new ticker every ~6 s): 104 MB, 962,000 candle rows, were held by
// nothing but unfinished background work for tickers up to 39 clicks back: 117 saves, 63 loads of the whole history and 55
// reads of the saved one, every one of them standing still at a pause. Why they stood still: work begun in the browser's idle
// time (requestIdleCallback) goes on in idle time after EVERY `scheduler.yield()` it awaits, and a slow PC whose member
// keeps clicking has almost none. After 20 s of rest the pile drained by itself: a queue with no limit, not a leak.
//
// Two small pieces, shared by the loads (data/barStore/network lakeSeed), the reads (utils/barsIDB, data/barStore/persist)
// and the charts that start them. The saves have their own line (data/barStore/saveLine.js). One switch for all of it:
// components/chart/pressSwitch.js pressLeftWorkOn (localStorage 'uct.press.leftWork').
//
// ⛔ NOTHING HERE MAKES THE WORK GO FASTER. A timer beside the pause would bring the turns back, and with them the work's cost
// between the clicks of the very PC that has no time to spare. What is still wanted waits as before; what is not is let go.

/** How long after a member leaves a ticker its unfinished work goes on: one who comes back within it finds it as it was. */
export const LEFT_GRACE_MS = 5000

/** ticker -> { n: the charts on it, ctl, timer: the grace running, or null } */
const _stays = new Map()

/**
 * A chart rests on `sym` and starts work nothing waits on (the depth of its other timeframes). Returns { signal, leave() }:
 * the signal aborts LEFT_GRACE_MS after the last chart that rests on the ticker has left it, never while another one does,
 * and not at all when one comes back in time. `signal` is null where the platform has no AbortController.
 */
export function stayOn(sym) {
  let s = _stays.get(sym)
  if (!s) { s = { n: 0, ctl: typeof AbortController === 'function' ? new AbortController() : null, timer: null }; _stays.set(sym, s) }
  if (s.timer != null) { clearTimeout(s.timer); s.timer = null }
  s.n++
  let gone = false
  return {
    signal: s.ctl ? s.ctl.signal : null,
    leave() {
      if (gone) return
      gone = true
      if (--s.n > 0) return
      s.timer = setTimeout(() => { s.timer = null; if (_stays.get(sym) === s) _stays.delete(sym); s.ctl?.abort() }, LEFT_GRACE_MS)
    },
  }
}

/** `pause` (a promise: the page's next free moment), or the moment `signal` aborts, whichever is first: work that was given up
 *  wakes and lets go of its rows, however long its next turn would have been. No signal: the pause itself. Never rejects. */
export function pauseOrLeft(pause, signal) {
  if (!signal) return pause
  if (signal.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const end = () => { signal.removeEventListener('abort', end); resolve() }
    signal.addEventListener('abort', end)
    Promise.resolve(pause).then(end, end)
  })
}
