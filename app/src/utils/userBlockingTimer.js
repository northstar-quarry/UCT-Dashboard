// app/src/utils/userBlockingTimer.js
//
// ⭐ (2026-12-18, the slow-PC switch breakdown: a click's row was named for the hidden layer ~70 ms after the pointer came to
// rest, against the 25 ms rule, and its draw landed after the click: the timers waited in the page's task queue behind the
// device worker's answers, hidden passes and after-paint timers) A TIMER FOR WORK THE MEMBER IS ABOUT TO NEED. Where the
// browser has the Prioritized Task Scheduling API (`scheduler.postTask`, Chromium), `fn` runs as a USER-BLOCKING task once
// `ms` has passed: the browser runs it ahead of the normal-priority tasks queued then (timers, worker messages, network
// callbacks), never inside a task already running. Elsewhere (and in tests: jsdom has no `scheduler`) a plain setTimeout,
// exactly as before. Only for small, rare work that decides what the member sees next (a resting pointer's row, the draw
// of the layer a press aimed): everything else stays at normal priority.

/**
 * @param {() => void} fn runs once
 * @param {number} ms the least wait
 * @returns {() => void} cancel (a no-op once `fn` ran)
 */
export function userBlockingTimer(fn, ms = 0, { sched = globalThis.scheduler } = {}) {
  const delay = Math.max(0, Number(ms) || 0)
  if (sched && typeof sched.postTask === 'function' && typeof AbortController === 'function') {
    try {
      const ac = new AbortController()
      // (an aborted task rejects: nothing to report)
      Promise.resolve(sched.postTask(fn, { priority: 'user-blocking', delay, signal: ac.signal })).catch(() => {})
      return () => ac.abort()
    } catch { /* an API that refuses the call: the plain timer */ }
  }
  const t = setTimeout(fn, delay)
  return () => clearTimeout(t)
}
