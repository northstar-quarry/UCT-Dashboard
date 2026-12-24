// ⭐ The SPA's quiet ride-through of a web deploy (2026-11-28). web has a Railway volume, so the old container stops
// before the new one serves: 33-63 s of 502s per deploy (measured over 8 deploys, Railway HTTP logs). THE STACK:
//   1. the front door (api/front_app.py, web-front) HOLDS reads, and replays writes that never reached web, within
//      FRONT_HOLD_SECONDS (45 s in production, 65 s planned): the primary layer for web deploys, boot reads included;
//   2. this module, the LAST layer: in-app GETs that still come back as a gateway 502 (the paths the front door does
//      not hold, or a hold that ran out), ridden quietly so the "Updating" banner shows only after its budget;
//   3. NO edge Worker is in the path (edge/site-edge-router, #3163, is parked).
// Loaded AFTER the page's load event (main.jsx, like perfBeacon), so it adds no first-open bytes.
//
// What it does, for SAME-ORIGIN GET / HEAD only:
//   * a 502 / 503 answer is ridden out for up to DEPLOY_BUDGET_MS; a network failure (TypeError) for only
//     NETWORK_BUDGET_MS (a real outage or offline must reach the callers' own fallbacks quickly: the notebook offline
//     layer, the device lake, AuthContext's transient state, lib/recovery.js). The caller's promise simply resolves later:
//     the view stays as it is, no error state, no toast.
//   * OFFLINE (`navigator.onLine === false` when a retry would start, or an `offline` event while waiting): no retry, the
//     answer or the failure goes straight to the caller. (ONE check, in the probe's loop: it covers offline-from-the-start
//     and offline-mid-ride alike.)
//   * ONE PROBE PER PAGE (review of #3169, F2): the first request to fail becomes the page's probe and retries (full
//     jitter on every delay, at most MAX_ATTEMPTS); every other request that fails, or starts, while the probe is out
//     WAITS for it and then tries once more. N requests after a deploy cost one retrying request, not N, and members
//     do not retry in lockstep.
//   * NOT retried: 504 (often a real slow endpoint the app already had), the app's own deliberate 503 (Retry-After or
//     X-Bars-Shed), an answer the edge already rode out (X-Site-Edge-Retry), streams (/api/stream/*, Accept:
//     text/event-stream), the bars data path (/api/bars*, /api/hist/, /api/seed/: its hedges, breakers and lake hold
//     bounds own its timing), any other method (a POST may have reached the app), cross-origin requests, an aborted
//     request (its own signal ends the wait at once), and a request that OPTS OUT: `init.deployRetry === false` or the
//     header `X-No-Deploy-Retry` (stripped before it is sent).
//   * While a probe waits, window gets `uct:deploy-retry` events ({ detail: { active, url } }) for an optional, quiet
//     indicator; nothing listens by default.
// Off with localStorage 'uct.deployRetry.disabled' = '1'.
//   * (2026-12-23, Lane CT) the FRONT DOOR's gap answer (502 + `X-Front-Gap`, after its hold ran out) carries
//     `Retry-After`: the next try waits that long (capped at RETRY_AFTER_CAP_MS, plus a little jitter so members do not
//     come back in lockstep) instead of the shorter jitter. And every gap answer this wrapper sees, on ANY same-origin
//     path (live prices and bars fail fast through the door, so they are often the first to say it), is reported to
//     lib/gapReadTimeout.js, so a read's own give-up timer knows a deploy is in progress and waits through it.

export const DEPLOY_BUDGET_MS = 45000
export const NETWORK_BUDGET_MS = 6000
export const MAX_ATTEMPTS = 10
export const CLIENT_BACKOFF_MS = [400, 800, 1600, 3200, 5000]
export const OPT_OUT_HEADER = 'X-No-Deploy-Retry'
export const RETRY_AFTER_CAP_MS = 10_000
export const RETRY_AFTER_JITTER_MS = 400
const RETRY_STATUS = new Set([502, 503])
const BARS_PATHS = ['/api/bars', '/api/hist/', '/api/seed/']

export function shouldRetryResponse(resp) {
  if (!resp || !RETRY_STATUS.has(resp.status)) return false
  const h = resp.headers
  // ⭐ ONLY A GATEWAY'S failure (review of #3169, F2): the app answers 502/503 on purpose in ~200 places (broker_sync,
  // note_sync, notebook AI, voice, "not ready yet" reads) and stamps every answer X-UCT-App: 1
  // (api/app_response_stamp.py). A stamped 502/503 is the app's answer: never ridden, and it never starts a probe.
  if (h && h.get && h.get('x-uct-app')) return false
  if (h && h.get && h.get('x-site-edge-retry')) return false
  if (resp.status === 503 && h && (h.get('retry-after') || h.get('x-bars-shed'))) return false
  return true
}

/** The front door's gap answer's `Retry-After`, in ms (capped), or 0 when the answer is not that or names no delay. */
export function frontGapRetryAfterMs(resp) {
  const h = resp && resp.headers
  if (!resp || resp.status !== 502 || !h || !h.get || !h.get('x-front-gap')) return 0
  const n = Number(h.get('retry-after'))
  return Number.isFinite(n) && n > 0 ? Math.min(n * 1000, RETRY_AFTER_CAP_MS) : 0
}

function requestFacts(input, init, origin) {
  const isReq = typeof Request !== 'undefined' && input instanceof Request
  const method = String((init && init.method) || (isReq && input.method) || 'GET').toUpperCase()
  let url
  try {
    url = new URL(isReq ? input.url : String(input), origin)
  } catch {
    return null
  }
  const headers = new Headers((init && init.headers) || (isReq ? input.headers : undefined))
  const optOut = (init && init.deployRetry === false) || headers.has(OPT_OUT_HEADER)
  return { method, url, accept: headers.get('accept') || '', optOut,
    signal: (init && init.signal) || (isReq ? input.signal : null) }
}

export function isRetryable(facts, origin) {
  if (!facts || facts.optOut) return false
  if (facts.method !== 'GET' && facts.method !== 'HEAD') return false
  if (facts.url.origin !== origin) return false
  const p = facts.url.pathname
  if (p.startsWith('/api/stream/')) return false
  if (BARS_PATHS.some((b) => p.startsWith(b))) return false
  if (facts.accept.includes('text/event-stream')) return false
  return true
}

/** The request as it should be SENT: the opt-out header and flag removed (they are this wrapper's, not the server's). */
function stripOptOut(input, init) {
  if (!init) return [input, init]
  const out = { ...init }
  delete out.deployRetry
  if (out.headers) {
    const h = new Headers(out.headers)
    if (h.has(OPT_OUT_HEADER)) { h.delete(OPT_OUT_HEADER); out.headers = h }
  }
  return [input, out]
}

function waitFor(ms, signal, sleep, offline) {
  return new Promise((resolve, reject) => {
    let done = false
    const finish = (fn) => { if (!done) { done = true; cleanup(); fn() } }
    const onAbort = () => finish(() => reject(new DOMException('Aborted', 'AbortError')))
    const onOffline = () => finish(() => resolve('offline'))
    const cleanup = () => {
      if (signal) signal.removeEventListener('abort', onAbort)
      if (offline) offline.off(onOffline)
    }
    if (signal) {
      if (signal.aborted) return onAbort()
      signal.addEventListener('abort', onAbort, { once: true })
    }
    if (offline) offline.on(onOffline)
    sleep(ms).then(() => finish(() => resolve('slept')))
  })
}

/** Wait for the page's probe, but no longer than the waiter's own signal: an aborted waiter (a superseded search, an
 *  unmounted read) rejects AbortError at once and never sends. */
function waitForProbe(p, signal) {
  const aborted = () => new DOMException('Aborted', 'AbortError')
  if (signal && signal.aborted) return Promise.reject(aborted())
  if (!signal) return p.catch(() => {})
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(aborted())
    signal.addEventListener('abort', onAbort, { once: true })
    p.catch(() => {}).then(() => { signal.removeEventListener('abort', onAbort); resolve() })   // an abort that lands
    // after the probe ends needs no check here: fetch() itself refuses an aborted signal without sending
  })
}

export function makeRetryFetch(baseFetch, {
  origin, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => Date.now(), random = Math.random,
  deployBudgetMs = DEPLOY_BUDGET_MS, networkBudgetMs = NETWORK_BUDGET_MS, maxAttempts = MAX_ATTEMPTS,
  emit = () => {}, disabled = () => false, isOffline = () => false, offline = null, onFrontGap = () => {},
} = {}) {
  let probe = null           // the page's one in-flight retrying request: Promise<void> that settles when it ends

  async function ride(send, facts, resp, err) {
    // this request is the probe (its first answer `resp` / failure `err` already in hand): wait, retry with full
    // jitter, until a good answer, the budget, the attempt cap, offline or abort
    const t0 = now()
    let waiting = false
    try {
      for (let attempt = 1; ; attempt++) {
        const budget = err ? networkBudgetMs : deployBudgetMs
        const cap = CLIENT_BACKOFF_MS[Math.min(attempt - 1, CLIENT_BACKOFF_MS.length - 1)]
        const ra = err ? 0 : frontGapRetryAfterMs(resp)                // the door said when: honour it
        const delay = ra ? ra + Math.floor(random() * RETRY_AFTER_JITTER_MS) : Math.floor(random() * cap)   // full jitter
        if (attempt >= maxAttempts || isOffline() || now() - t0 + delay > budget
            || (facts.signal && facts.signal.aborted)) {
          if (err) throw err
          return resp
        }
        if (!waiting) { waiting = true; emit({ active: true, url: facts.url.pathname }) }
        if (await waitFor(delay, facts.signal, sleep, offline) === 'offline') {
          if (err) throw err
          return resp
        }
        resp = null
        err = null
        try {
          resp = await send()
        } catch (e) {
          if (e && e.name === 'AbortError') throw e
          err = e
        }
        if (!(err || shouldRetryResponse(resp))) return resp
      }
    } finally {
      if (waiting) emit({ active: false, url: facts.url.pathname })
    }
  }

  return async function retryFetch(input, init) {
    const facts = disabled() ? null : requestFacts(input, init, origin)
    const sameOrigin = !!(facts && facts.url.origin === origin)
    const [sendInput, sendInit] = stripOptOut(input, init)
    const send = () => baseFetch(sendInput, sendInit).then((r) => {
      if (sameOrigin && r && r.status === 502 && r.headers && r.headers.get && r.headers.get('x-front-gap')) {
        try { onFrontGap() } catch { /* a reporter must never break a request */ }
      }
      return r
    })
    if (!isRetryable(facts, origin)) return send()
    if (probe) {                                       // the page is riding out a failure: wait for the probe
      await waitForProbe(probe, facts.signal)
      return send()
    }
    let resp = null
    let err = null
    try {
      resp = await send()
    } catch (e) {
      if (e && e.name === 'AbortError') throw e
      err = e
    }
    if (!(err || shouldRetryResponse(resp))) {
      if (err) throw err
      return resp
    }
    if (probe) {                                       // someone else became the probe meanwhile: wait, then once more
      await waitForProbe(probe, facts.signal)
      return send()
    }
    let release
    probe = new Promise((r) => { release = r })
    try {
      return await ride(send, facts, resp, err)
    } finally {
      const p = probe
      probe = null
      release()
      void p
    }
  }
}

/** Where a gap answer is written for lib/gapReadTimeout.js (its FRONT_GAP_AT_KEY; deployRetryFetch.test.js pins the two
 *  together). A window property, not an import: an import would make that module a chunk of its own, named in the preload
 *  list of every chunk that opens a chart, and so add bytes to first open. */
const FRONT_GAP_AT_KEY = '__uctFrontGapAt'

export function installDeployRetryFetch(win = typeof window !== 'undefined' ? window : undefined,
  onFrontGap = () => { try { win[FRONT_GAP_AT_KEY] = Date.now() } catch { /* ignore */ } }) {
  if (!win || !win.fetch || win.fetch.__uctDeployRetry) return
  const base = win.fetch.bind(win)
  const wrapped = makeRetryFetch(base, {
    origin: win.location.origin,
    onFrontGap,
    emit: (detail) => { try { win.dispatchEvent(new CustomEvent('uct:deploy-retry', { detail })) } catch { /* ignore */ } },
    disabled: () => { try { return win.localStorage.getItem('uct.deployRetry.disabled') === '1' } catch { return false } },
    isOffline: () => { try { return win.navigator && win.navigator.onLine === false } catch { return false } },
    offline: {
      on: (fn) => { try { win.addEventListener('offline', fn) } catch { /* ignore */ } },
      off: (fn) => { try { win.removeEventListener('offline', fn) } catch { /* ignore */ } },
    },
  })
  wrapped.__uctDeployRetry = true
  win.fetch = wrapped
}
