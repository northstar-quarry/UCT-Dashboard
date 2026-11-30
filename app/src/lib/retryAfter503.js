// ⭐ Sign-in, the 2FA step and sign-out ride out a web DEPLOY DRAIN (2026-11-30: a member got an error on
// POST /api/auth/login and on sign-out during the 07:02Z swap).
//
// While a web container drains, a request it cannot finish is answered 503 + Retry-After: 2 (the shed in
// api/services/web_follower_proxy.py). deployRetryFetch.js rides GETs only and leaves a 503 WITH Retry-After to its
// caller, so these POSTs ride it here: wait what Retry-After says (capped), send the same request again, at most
// MAX_RETRIES times. Repeating them is safe: a login or a 2FA verify that never answered created no session the member
// can see, and a sign-out is idempotent. A 503 WITHOUT Retry-After (a gateway's) is returned at once, as before.

export const MAX_RETRIES = 2
export const MAX_WAIT_MS = 5000
/** Shown when the server is still restarting after the retries (or its answer had no readable detail). */
export const RESTARTING_MESSAGE = 'Server restarting, try again in a moment'

/** The wait a 503 asks for, in ms (Retry-After in seconds, capped), or null when it asks for none. */
export function retryAfterMs(res) {
  if (!res || res.status !== 503 || !res.headers || !res.headers.get) return null
  const raw = res.headers.get('retry-after')
  if (raw == null || String(raw).trim() === '') return null
  const s = Number(raw)
  if (!Number.isFinite(s) || s < 0) return null
  return Math.min(s * 1000, MAX_WAIT_MS)
}

/** fetch(input, init), riding a 503 + Retry-After up to MAX_RETRIES times. `init.body` must be re-sendable (a string). */
export async function fetchRiding503(input, init, { sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  let res = await fetch(input, init)
  for (let i = 0; i < MAX_RETRIES; i++) {
    const ms = retryAfterMs(res)
    if (ms == null) break
    await sleep(ms)
    res = await fetch(input, init)
  }
  return res
}

/** The error detail of a failed answer; the honest restarting message for a 503 that says nothing readable. */
export async function failureDetail(res, fallback) {
  const body = await Promise.resolve().then(() => res.json()).catch(() => ({}))
  if (body && typeof body.detail === 'string' && body.detail) return body.detail
  return res.status === 503 ? RESTARTING_MESSAGE : fallback
}
