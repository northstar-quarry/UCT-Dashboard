// ── Send to my phone (Lane P, roadmap X8, 2026-12-21) ─────────────────────────────────────────────────────────────
//
// The member is looking at something on the computer (a chart, an alert, a Wire section, a note, a ticker), presses
// one control, and their phone gets a notification that opens exactly that in the UCT app. Server:
// api/services/send_to_phone.py (it REBUILDS the link from an allow-list; nothing here is trusted as a URL) and
// /api/me/send-to-phone. The control: components/SendToPhoneButton.jsx, mounted through components/SendToPhone.jsx.
//
// This module holds the pure parts (what the target is, what the toast says, which device may send) and the small
// status store every control on a page shares: ONE status read per page, asked again at most every 10 minutes, and
// never for a signed-out visitor or on a device that is itself the phone.

import { chartsLinkPath } from './chartDeepLink'
import { HUB_HOME, HUB_PARAM } from './hubLink'
import { hasNativeCapability } from './nativeBridge'
import { getPlaceDetail, placeDeviceClass, placeOnScreen, tfLabel } from './places'

export const SEND_TO_PHONE_URL = '/api/me/send-to-phone'
/** A status answer is reused this long; a control that mounts later asks again. */
export const STATUS_FRESH_MS = 10 * 60 * 1000

export const SENT_FAILED = 'Could not send it to your phone. Check your connection and try again.'

// ── which device may send ─────────────────────────────────────────────────────────────────────────

/**
 * May THIS device show the control? Not a phone (by the device, never the window: a narrow desktop window is still
 * the desktop), and not an app that receives the member's notifications itself (it is a destination: it would be
 * sending to itself). So: a computer's browser, the desktop app, a tablet's browser.
 */
export function isSenderDevice(win = typeof window !== 'undefined' ? window : null) {
  if (hasNativeCapability('native-push')) return false
  return placeDeviceClass(win) !== 'phone'
}

// ── the target ────────────────────────────────────────────────────────────────────────────────────

const sym = (v) => String(v || '').trim().toUpperCase()

/**
 * What to send, as `{ url, title }`, or null when there is nothing to name. One of:
 *   { ticker }                 the ticker hub (price, chart, news in one sheet), the phone's own ticker view
 *   { chart: { symbol, tf } }  that chart at that timeframe
 *   { alert: { symbol, id } }  that price alert, on its chart
 *   { path, title }            a view of this site by its path (a note, a research page)
 *   nothing                    the place on screen now (the page, the chart's symbol and timeframe, the Wire section)
 * The server rebuilds the link and names the notification from it, so this is a description, never an authority.
 */
export function resolveTarget({ ticker, chart, alert, path, title } = {}, win = typeof window !== 'undefined' ? window : null) {
  if (ticker) {
    const s = sym(ticker)
    return s ? { url: `${HUB_HOME}?${HUB_PARAM}=${encodeURIComponent(s)}`, title: s } : null
  }
  if (alert) {
    const s = sym(alert.symbol)
    return s && alert.id ? { url: chartsLinkPath({ symbol: s, alert: alert.id }), title: `${s} alert` } : null
  }
  if (chart) {
    const s = sym(chart.symbol)
    const tf = chart.tf ? String(chart.tf) : ''
    return s ? { url: chartsLinkPath({ symbol: s, tf: tf || undefined }), title: `${s}${tf ? ` ${tfLabel(tf)}` : ''} chart` } : null
  }
  if (path) return typeof path === 'string' && path.startsWith('/') ? { url: path, title: title ? String(title) : '' } : null
  const loc = win?.location
  if (!loc) return null
  return placeOnScreen({ pathname: loc.pathname, search: loc.search, hash: loc.hash }, getPlaceDetail())
}

// ── the status store ──────────────────────────────────────────────────────────────────────────────

let snap = null          // { uid, at, available, reason, message, phones } | null before an answer
let inflight = null      // { uid, promise }
const subs = new Set()

const emit = () => { for (const fn of [...subs]) { try { fn() } catch { /* a listener's own fault */ } } }

export const getSendToPhoneStatus = () => snap
export function subscribeSendToPhone(fn) { subs.add(fn); return () => { subs.delete(fn) } }
export function resetSendToPhoneForTests() { snap = null; inflight = null; subs.clear() }

// The test host's side (src/test-setup.js sets this global before every test): the status read is taken away, so a
// suite written before this control, whose fetch mock counts calls, never meets a GET it did not arm. The suites of
// this feature arm it. Nothing sets it in a build; a page that did would only hide the control.
const statusOff = () => globalThis.__UCT_TEST_NO_SEND_TO_PHONE_STATUS__ === true
export function __setSendToPhoneStatusOffForTests(off) { globalThis.__UCT_TEST_NO_SEND_TO_PHONE_STATUS__ = !!off }

function normalize(uid, j, now) {
  const phones = Array.isArray(j?.phones) ? j.phones.filter((p) => p && typeof p.id === 'string') : []
  return {
    uid, at: now, available: j?.available === true && phones.length > 0,
    reason: typeof j?.reason === 'string' ? j.reason : null,
    message: typeof j?.message === 'string' ? j.message : null, phones,
  }
}

async function readStatus(uid, fetchImpl, now) {
  let answer = null
  try {
    const r = await fetchImpl(SEND_TO_PHONE_URL, { credentials: 'same-origin' })
    if (r && r.ok) answer = await r.json()
  } catch {
    // ⛔ A read that FAILED is "not known", never "no phone": nothing is stored from it and nothing is said from it.
    // The last answer this member had stands; with none, the control stays undrawn (it cannot work unconfirmed).
    answer = null
  }
  if (answer) { snap = normalize(uid, answer, now); emit() }
  return ownStatus(snap, uid)
}

/**
 * The member's status, asked once and shared: a fresh answer for this member is returned as is, a request already in
 * flight is joined. Resolves the member's latest answer, or null when there is none (signed out, or never read).
 * Never rejects.
 */
export function loadSendToPhoneStatus(uid, { force = false, fetchImpl = fetch, now = Date.now() } = {}) {
  if (!uid || statusOff()) return Promise.resolve(null)
  if (!force && snap && snap.uid === uid && now - snap.at < STATUS_FRESH_MS) return Promise.resolve(snap)
  if (inflight && inflight.uid === uid) return inflight.promise
  const promise = readStatus(uid, fetchImpl, now)
    .finally(() => { if (inflight && inflight.promise === promise) inflight = null })
  inflight = { uid, promise }
  return promise
}

/** The answer that belongs to `uid`, or null: another member's answer is never this member's (a shared computer). Pure. */
export function ownStatus(status, uid) {
  return uid && status && status.uid === uid ? status : null
}

/** Can the member this answer belongs to send right now? `normalize` is where "available" is decided. Pure. */
export function canSend(status) {
  return !!status?.available
}

// ── the send ──────────────────────────────────────────────────────────────────────────────────────

/** "Sent to your iPhone" / "Sent to your 2 devices". Pure. */
export function sentSentence(result) {
  const label = typeof result?.label === 'string' && result.label ? result.label : 'phone'
  return `Sent to your ${label}`
}

/**
 * Send `target` ({ url, title }) to the member's phones (or the one `device` id names). Resolves
 * `{ ok, tone, message, result }`: the sentence to show and whether it went. Never throws.
 */
export async function sendToPhone(target, { device, fetchImpl = fetch } = {}) {
  if (!target || typeof target.url !== 'string') return { ok: false, tone: 'error', message: SENT_FAILED, result: null }
  let r
  let j = null
  try {
    r = await fetchImpl(SEND_TO_PHONE_URL, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: target.url, title: target.title || undefined, device: device || undefined }),
    })
  } catch {
    return { ok: false, tone: 'error', message: SENT_FAILED, result: null }
  }
  try {
    j = await r.json()
  } catch {
    j = null      // a body that is not JSON (a proxy's error page): the status alone decides, as "could not send"
  }
  if (r.ok && j?.sent === true) return { ok: true, tone: 'info', message: sentSentence(j), result: j }
  if (r.ok && j?.queued === true) return { ok: true, tone: 'info', message: j.message || 'Sending to your phone.', result: j }
  // The server's own sentence (it is written for a member): why it did not go, or why it was refused.
  const said = (r.ok ? j?.message : j?.detail)
  return { ok: false, tone: 'error', message: typeof said === 'string' && said ? said : SENT_FAILED, result: j }
}
