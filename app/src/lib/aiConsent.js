// ⭐ AI consent (App Store 5.1.2(i), 2026-12-19). Before anything a member typed, said, uploaded or stored goes to
// Anthropic, OpenAI or Perplexity, the member says yes once, in the product. The SERVER enforces it: every route that
// sends member content answers 428 `{ detail: { code: 'ai_consent_required', providers: [...] } }` to a member with no
// yes on file (api/services/ai_consent.py, api/middleware/ai_consent_gate.py), before any provider call.
//
// This module is the client half:
//   * installAiConsentFetch() wraps window.fetch ONCE. A same-origin answer of 428 + that code opens the consent sheet
//     (components/AiConsentSheet.jsx, mounted by App). "Allow" records the yes (POST /api/ai-consent) and sends the
//     SAME request again, so the feature the member asked for just runs. "Not now" hands the original 428 back to the
//     caller, records nothing, and the sheet asks again next time.
//   * Every other answer passes through untouched; nothing is read or delayed.
//   * Many requests refused at once share ONE sheet.
// Existing members keep working: the first AI request after this ships shows the sheet once.
//
// The same wrapper also keeps the short list of failed requests a problem report carries (Help, Release 2):
// a same-origin answer that is not ok, or a request that never got an answer, is noted as pathname + status in
// memory (lib/reportTrail.js: no query string, no body, nothing written anywhere). The answer itself is untouched.

import { noteFailedRequest } from './reportTrail'

export const CONSENT_CODE = 'ai_consent_required'

let pending = null          // { payload, resolve } while the sheet is open
const listeners = new Set()

export function subscribe(fn) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export function currentRequest() {
  return pending ? pending.payload : null
}

function emit() {
  for (const fn of listeners) fn()
}

/** Open the sheet (or join the one already open). Resolves true when the member allowed, false otherwise. */
export function requestConsent(payload) {
  if (pending) return pending.promise
  let resolve
  const promise = new Promise((r) => { resolve = r })
  pending = { payload: payload || {}, resolve, promise }
  emit()
  return promise
}

/** Called by the sheet. `allowed` true only after the server recorded the yes. */
export function settleConsent(allowed) {
  const p = pending
  pending = null
  emit()
  if (p) p.resolve(!!allowed)
}

export async function saveConsent(granted, fetchImpl) {
  const f = fetchImpl || (typeof window !== 'undefined' && window.__uctRawFetch) || fetch
  const r = await f('/api/ai-consent', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ granted: !!granted }),
  })
  if (!r.ok) throw new Error(`ai-consent ${r.status}`)
  const data = await r.json()
  knownGranted = !!(data && data.granted)
  return data
}

// A yes this page has already seen (from GET or POST /api/ai-consent), so a second read-aloud asks the server nothing.
// Any POST (the sheet, or the Settings switch turning it off) overwrites it.
let knownGranted = false

/** Test seam: forget the remembered answer. */
export function resetKnownConsent() {
  knownGranted = false
}

/** For a request the fetch wrapper CANNOT see: a URL handed to `<audio src>` (read-aloud's GET /api/voice/tts/stream
 *  is guarded, and an element's request never passes through window.fetch, so a 428 there is a silent dead player).
 *  Asks GET /api/ai-consent first; with no yes on file it opens the consent sheet and resolves to the member's answer.
 *  Resolves true when the state cannot be read (signed out, server error): the caller's own request then reports that
 *  failure the way it always has, and the server still refuses without a yes. */
export async function ensureAiConsent(fetchImpl) {
  if (knownGranted) return true
  const f = fetchImpl || (typeof window !== 'undefined' && window.__uctRawFetch) || fetch
  let state
  try {
    const r = await f('/api/ai-consent', { credentials: 'same-origin' })
    if (!r.ok) return true
    state = await r.json()
  } catch {
    return true
  }
  if (state && state.granted) {
    knownGranted = true
    return true
  }
  return requestConsent({ code: CONSENT_CODE, providers: state && state.providers })
}

/** A refused answer's `detail`, already read, that says so: the member was asked and answered "Not now". That is an answer, not a failure. */
export const isNotNow = (detail) => detail?.code === CONSENT_CODE

/** The 428 payload when `resp` is the consent refusal, else null. Reads a CLONE: the caller still gets an unread body. */
export async function consentRefusal(resp) {
  if (!resp || resp.status !== 428) return null
  try {
    const body = await resp.clone().json()
    const d = body && body.detail
    return isNotNow(d) ? d : null
  } catch {
    return null
  }
}

function sameOrigin(input) {
  try {
    const isReq = typeof Request !== 'undefined' && input instanceof Request
    const u = new URL(isReq ? input.url : String(input), window.location.href)
    return u.origin === window.location.origin
  } catch {
    return false
  }
}

export function wrapFetch(rawFetch) {
  return async function aiConsentFetch(input, init) {
    if (!sameOrigin(input)) return rawFetch(input, init)
    const isReq = typeof Request !== 'undefined' && input instanceof Request
    const again = isReq ? input.clone() : input
    const send = async (what) => {
      let resp
      try {
        resp = await rawFetch(what, init)
      } catch (err) {
        // no answer at all (offline, dropped). A request the page itself cancelled is not a failure.
        if (!(err && err.name === 'AbortError')) noteFailedRequest(what, 0)
        throw err
      }
      if (resp && resp.ok === false) noteFailedRequest(what, resp.status)
      return resp
    }
    const resp = await send(input)
    const refusal = await consentRefusal(resp)
    if (!refusal) return resp
    const allowed = await requestConsent(refusal)
    if (!allowed) return resp
    return send(again)
  }
}

export function installAiConsentFetch() {
  if (typeof window === 'undefined' || window.__uctAiConsentFetch) return
  const raw = window.fetch.bind(window)
  window.__uctRawFetch = raw
  window.fetch = wrapFetch(raw)
  window.__uctAiConsentFetch = true
}
