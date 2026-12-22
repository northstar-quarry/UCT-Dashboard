// WHEN the phone app asks for a store rating (uct-ios bridge v8, capability `store-review`; lane A1).
//
// The way the top apps do it: the store's own sheet (iOS App Store, Google Play In-App Review), asked for only right
// after something went WELL for a member who already uses the app, never on a first launch, never after an error,
// rarely. This module is the moment; the shell is the cap (one ask per 120 days, at most 3 a year, never over the
// Face ID lock or the update screen). Neither store says whether the sheet showed, so we only remember that we asked.
//
// Rules, all of which must hold (reviewVerdict):
//  - the member has used the app on at least RULES.minActiveDays different days, the first at least
//    RULES.minAgeDays ago (so never the first launch, never the first week);
//  - a success just happened: a price or indicator alert was created, or a symbol was added to a watchlist
//    (notePositiveMoment is called by those writers only after the server said yes);
//  - nothing went wrong: no crash screen in the last RULES.errorQuietDays, no uncaught error in this page's life,
//    the page is visible and online;
//  - not asked in the last RULES.cooldownDays on this device (the shell keeps its own cap too);
//  - the account is not the App Review demo account or a synthetic one (/api/auth/me `store_review_ok`, decided by
//    the server, which knows APP_REVIEW_EMAIL; a member is never asked inside Apple's review).
// A browser, the desktop app and an older phone app: nothing happens (no capability).
import { hasNativeCapability, requestStoreReview } from './nativeBridge'

export const RULES = Object.freeze({
  minActiveDays: 4,
  minAgeDays: 7,
  cooldownDays: 120,
  errorQuietDays: 3,
  // No Google Play on the phone (the shell answered 'unavailable'): look again after this long, not on every success.
  unavailableRetryDays: 30,
  // After the success, so the member first sees its own confirmation ("Alert set", "NVDA added").
  delayMs: 2000,
})
const DAY = 86_400_000
const MAX_DAYS_KEPT = 30

export const STATE_KEY = 'uct.reviewPrompt.v1'
export const ERROR_KEY = 'uct.reviewPrompt.errorAt'
/** One record per account on this device: two people sharing a phone never share a count. */
export const stateKey = (userId) => `${STATE_KEY}.u${userId}`

let currentUser = null
let erroredThisPage = false
let inflight = null
let watching = false

function storage() {
  try { return globalThis.localStorage || null } catch { return null }
}

function readJson(key, fallback) {
  try {
    const raw = storage()?.getItem(key)
    const v = raw ? JSON.parse(raw) : null
    return v && typeof v === 'object' ? v : fallback
  } catch { return fallback }
}

function writeJson(key, value) {
  try { storage()?.setItem(key, JSON.stringify(value)) } catch { /* storage off: nothing remembered, nothing asked */ }
}

/** The member's local calendar day, YYYY-MM-DD. */
export function dayOf(ms) {
  const d = new Date(ms)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

export function readState(userId) {
  const s = readJson(stateKey(userId), {})
  return {
    firstSeen: Number.isFinite(s.firstSeen) ? s.firstSeen : null,
    days: Array.isArray(s.days) ? s.days.filter((d) => typeof d === 'string').slice(-MAX_DAYS_KEPT) : [],
    lastAsk: Number.isFinite(s.lastAsk) ? s.lastAsk : null,
    excluded: s.excluded === true,
  }
}

/**
 * Why not now ('' = ask). Pure: every input is passed in, so the tests pin each rule.
 * @param {{firstSeen:number|null, days:string[], lastAsk:number|null, excluded:boolean}} state
 * @param {{now:number, errorAt?:number|null, erroredThisPage?:boolean, visible?:boolean, online?:boolean}} ctx
 */
export function reviewVerdict(state, { now, errorAt = null, erroredThisPage: errored = false, visible = true, online = true }) {
  if (!state || state.excluded) return 'excluded'
  if (!state.firstSeen || now - state.firstSeen < RULES.minAgeDays * DAY) return 'too_new'
  if (state.days.length < RULES.minActiveDays) return 'too_few_days'
  if (state.lastAsk && now - state.lastAsk < RULES.cooldownDays * DAY) return 'cooldown'
  if (errored || (errorAt && now - errorAt < RULES.errorQuietDays * DAY)) return 'error'
  if (!visible) return 'hidden'
  if (!online) return 'offline'
  return ''
}

/** A crash screen (ErrorBoundary): no rating ask for a few days. Also counts for this page's life. */
export function noteAppError(now = Date.now()) {
  erroredThisPage = true
  try { storage()?.setItem(ERROR_KEY, String(now)) } catch { /* storage off */ }
}

function watchErrors(win) {
  if (watching || !win || typeof win.addEventListener !== 'function') return
  watching = true
  // An uncaught error anywhere in this page's life: not the moment to ask for anything.
  win.addEventListener('error', (e) => { if (e && e.error) erroredThisPage = true })
  win.addEventListener('unhandledrejection', () => { erroredThisPage = true })
}

/**
 * The member opened the app (once per page load, signed in). Counts the day. A no-op outside a phone app that has
 * the capability.
 */
export function noteAppSession(userId, { now = Date.now(), win = globalThis.window } = {}) {
  if (userId == null || userId === '' || !hasNativeCapability('store-review')) return false
  currentUser = String(userId)
  watchErrors(win)
  const s = readState(currentUser)
  const today = dayOf(now)
  const days = s.days.includes(today) ? s.days : [...s.days, today].slice(-MAX_DAYS_KEPT)
  writeJson(stateKey(currentUser), { ...s, firstSeen: s.firstSeen ?? now, days })
  return true
}

/** The member signed out (or another one signed in): nothing is asked for the previous account. */
export function endAppSession() {
  currentUser = null
}

const sleep = (ms) => new Promise((r) => { setTimeout(r, ms) })

function context(win, now) {
  const errorAt = Number(storage()?.getItem(ERROR_KEY)) || null
  return {
    now,
    errorAt,
    erroredThisPage,
    visible: !win?.document || win.document.visibilityState !== 'hidden',
    online: !win?.navigator || win.navigator.onLine !== false,
  }
}

async function serverAllows(fetchImpl) {
  try {
    const r = await fetchImpl('/api/auth/me', { credentials: 'same-origin' })
    if (!r || !r.ok) return null
    const body = await r.json()
    return body && body.store_review_ok === true
  } catch { return null }
}

/**
 * Something went well ('alert_created' | 'watchlist_add'). If every rule holds, the store's rating sheet is asked for a
 * moment later. Never throws, never awaits anything the caller needs: callers fire and forget. Resolves to the reason
 * it did not ask, or 'asked'.
 */
export function notePositiveMoment(kind, { win = globalThis.window, fetchImpl = globalThis.fetch, now = Date.now } = {}) {
  if (!hasNativeCapability('store-review')) return Promise.resolve('no_app')
  if (!currentUser) return Promise.resolve('signed_out')
  if (inflight) return inflight
  const user = currentUser
  const run = async () => {
    const first = reviewVerdict(readState(user), context(win, now()))
    if (first) return first
    await sleep(RULES.delayMs)
    if (currentUser !== user) return 'signed_out'
    const again = reviewVerdict(readState(user), context(win, now()))
    if (again) return again
    const ok = await serverAllows(fetchImpl)
    if (ok === null) return 'offline'
    if (!ok) {
      writeJson(stateKey(user), { ...readState(user), excluded: true })
      return 'excluded'
    }
    const answer = await requestStoreReview()
    const t = now()
    const s = readState(user)
    if (answer?.requested) {
      writeJson(stateKey(user), { ...s, lastAsk: t })
      return 'asked'
    }
    const reason = answer?.reason || 'unavailable'
    // The shell's own cap said no: follow it here too, so we stop asking it on every success.
    if (reason === 'cooldown' || reason === 'cap') writeJson(stateKey(user), { ...s, lastAsk: t })
    else if (reason === 'unavailable') {
      writeJson(stateKey(user), { ...s, lastAsk: t - (RULES.cooldownDays - RULES.unavailableRetryDays) * DAY })
    }
    return reason
  }
  inflight = run().catch(() => 'error').finally(() => { inflight = null })
  return inflight
}

/** Tests only. */
export function resetReviewPromptForTests() {
  currentUser = null
  erroredThisPage = false
  inflight = null
  watching = false
}
