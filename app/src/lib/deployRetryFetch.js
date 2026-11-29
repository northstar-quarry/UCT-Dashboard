// ⭐ The SPA's quiet ride-through of a web deploy (2026-11-28). web has a Railway volume, so the old container stops
// before the new one serves: 33-63 s of 502s per deploy (measured over 8 deploys, Railway HTTP logs). The site Worker
// (edge/site-edge-router) retries at the edge; this is the in-app layer under it, for when the Worker is not deployed
// or has spent its budget. Installed FIRST (main.jsx), so bootFetch's /api/auth/me goes through it too.
//
// What it does, for SAME-ORIGIN GET / HEAD only:
//   * a 502 / 503 / 504 answer, or a network failure (TypeError), is retried with backoff inside
//     CLIENT_RETRY_BUDGET_MS, and the caller's promise simply resolves later: the view stays as it is, no error state,
//     no toast. AuthContext's transient handling (a 5xx on /api/auth/me is "transient", never "logged out") still
//     applies if the budget runs out.
//   * NOT retried: the app's own deliberate 503 (Retry-After or X-Bars-Shed: the callers handle "warming" already), an
//     answer the edge already rode out (X-Site-Edge-Retry), streams (/api/stream/*, Accept: text/event-stream), any
//     other method (a POST may have reached the app), cross-origin requests, and an aborted request (its own signal
//     ends the wait at once).
//   * While a retry waits, window gets `uct:deploy-retry` events ({ detail: { active, url } }) for an optional, quiet
//     indicator; nothing listens by default.
// Off with localStorage 'uct.deployRetry.disabled' = '1'.

export const CLIENT_RETRY_BUDGET_MS = 45000
export const CLIENT_BACKOFF_MS = [300, 600, 1200, 2400, 4000]
const RETRY_STATUS = new Set([502, 503, 504])

export function shouldRetryResponse(resp) {
  if (!resp || !RETRY_STATUS.has(resp.status)) return false
  const h = resp.headers
  if (h && h.get && h.get('x-site-edge-retry')) return false
  if (resp.status === 503 && h && (h.get('retry-after') || h.get('x-bars-shed'))) return false
  return true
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
  return { method, url, accept: headers.get('accept') || '', signal: (init && init.signal) || (isReq ? input.signal : null) }
}

export function isRetryable(facts, origin) {
  if (!facts) return false
  if (facts.method !== 'GET' && facts.method !== 'HEAD') return false
  if (facts.url.origin !== origin) return false
  if (facts.url.pathname.startsWith('/api/stream/')) return false
  if (facts.accept.includes('text/event-stream')) return false
  return true
}

function abortableSleep(ms, signal, sleep) {
  if (!signal) return sleep(ms)
  if (signal.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'))
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new DOMException('Aborted', 'AbortError'))
    signal.addEventListener('abort', onAbort, { once: true })
    sleep(ms).then(() => { signal.removeEventListener('abort', onAbort); resolve() })
  })
}

export function makeRetryFetch(baseFetch, {
  origin, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => Date.now(),
  budgetMs = CLIENT_RETRY_BUDGET_MS, emit = () => {}, disabled = () => false,
} = {}) {
  return async function retryFetch(input, init) {
    const facts = disabled() ? null : requestFacts(input, init, origin)
    if (!isRetryable(facts, origin)) return baseFetch(input, init)
    const t0 = now()
    let waiting = false
    try {
      for (let i = 0; ; i++) {
        let resp = null
        let err = null
        try {
          resp = await baseFetch(input, init)
        } catch (e) {
          if (e && e.name === 'AbortError') throw e
          err = e
        }
        const retry = err ? true : shouldRetryResponse(resp)
        const delay = CLIENT_BACKOFF_MS[Math.min(i, CLIENT_BACKOFF_MS.length - 1)]
        if (!retry || now() - t0 + delay > budgetMs || (facts.signal && facts.signal.aborted)) {
          if (err) throw err
          return resp
        }
        if (!waiting) { waiting = true; emit({ active: true, url: facts.url.pathname }) }
        await abortableSleep(delay, facts.signal, sleep)
      }
    } finally {
      if (waiting) emit({ active: false, url: facts.url.pathname })
    }
  }
}

export function installDeployRetryFetch(win = typeof window !== 'undefined' ? window : undefined) {
  if (!win || !win.fetch || win.fetch.__uctDeployRetry) return
  const base = win.fetch.bind(win)
  const wrapped = makeRetryFetch(base, {
    origin: win.location.origin,
    emit: (detail) => { try { win.dispatchEvent(new CustomEvent('uct:deploy-retry', { detail })) } catch { /* ignore */ } },
    disabled: () => { try { return win.localStorage.getItem('uct.deployRetry.disabled') === '1' } catch { return false } },
  })
  wrapped.__uctDeployRetry = true
  win.fetch = wrapped
}
