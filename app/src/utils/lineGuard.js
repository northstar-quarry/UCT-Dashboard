// app/src/utils/lineGuard.js: A CHART'S REQUEST THAT NEVER ANSWERS IS GIVEN UP AND ASKED AGAIN (2026-12-10).
//
// On a line that drops without saying so (a phone between towers, a dying Wi-Fi, a laptop that slept), a request sent just
// before can stay out until the browser itself gives up, which is its own business: seconds, or minutes. Nothing here
// gave up sooner, and everything waited on it: the chart's next poll, the reconnect's catch-up and the member's Retry
// all JOIN the request already out (data/barStore/network.js sends one at a time per key), and two background ones held
// both of the shared lane's slots (utils/prefetchBars.js), so no row was warmed until they settled.
//
// Now a bars or history read with no answer HEADERS after HEADERS_DEADLINE_MS is a failed request, and takes the path a
// failed request always took (the loop's backoff, the lake's "asked again"). Headers, not the whole answer: a slow
// line that is moving is not a dead one, so a body has BODY_DEADLINE_MS. And a chart's request already out for
// STALE_ASK_MS is dropped for a new one when something says the line is back (network.kick).
//
// The server's own slowest honest answer is well inside: the edge gives the bars tier 8 s, then asks web.
//
// ⛔ OFF unless this browser says so: localStorage['uct.lineGuard'] = '1' (LINE_GUARD_DEFAULT_ON). Off, every request
// is sent exactly as before. Imports nothing.

export const LINE_GUARD_KEY = 'uct.lineGuard'
export const LINE_GUARD_DEFAULT_ON = false
export const HEADERS_DEADLINE_MS = 20_000
export const BODY_DEADLINE_MS = 120_000
export const STALE_ASK_MS = 8_000

let _on = null
/** Is the guard on in this browser? '1' on, '0' off, anything else the default. Read once per page load. */
export function lineGuardOn() {
  if (_on === null) {
    let v = null
    try { v = globalThis.localStorage?.getItem(LINE_GUARD_KEY) ?? null } catch { v = null }
    _on = v === '1' ? true : v === '0' ? false : LINE_GUARD_DEFAULT_ON
  }
  return _on
}
/** Tests: a new page load. */
export function __resetLineGuardForTests() { _on = null }

/** Never an AbortError: nobody left, the line did not answer, so it is an error to ask again after. */
export class LineTimeoutError extends Error {
  constructor(what) { super(`no answer: ${what}`); this.name = 'LineTimeoutError'; this.lineTimeout = true }
}

/**
 * `read(await ask(signal))`, given up (LineTimeoutError, the request aborted) when `ask` has no response after
 * HEADERS_DEADLINE_MS, or `read` has not finished BODY_DEADLINE_MS after it. The caller's `signal` aborts it as ever.
 * Guard off: exactly `read(await ask(signal))`, with the caller's own signal.
 */
export async function guardedFetch(ask, read, signal) {
  if (!lineGuardOn() || typeof AbortController === 'undefined') return read(await ask(signal))
  const ac = new AbortController()
  const leave = () => ac.abort(signal.reason)
  if (signal?.aborted) leave()
  else signal?.addEventListener?.('abort', leave, { once: true })
  let giveUp = null
  let timer = null
  const late = new Promise((_, reject) => {
    giveUp = (what) => { const e = new LineTimeoutError(what); reject(e); ac.abort(e) }
  })
  late.catch(() => {})
  const arm = (what, ms) => { clearTimeout(timer); timer = setTimeout(() => giveUp(what), ms) }
  try {
    arm('headers', HEADERS_DEADLINE_MS)
    const res = await Promise.race([ask(ac.signal), late])
    arm('body', BODY_DEADLINE_MS)
    return await Promise.race([read(res), late])
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener?.('abort', leave)
  }
}
