// "Watch a ticker" on the phone's Lock Screen: the page's half (uct-ios lane L, roadmap X14).
//
// Inside the phone app (capability `live-activity`, bridge v7) a member can pin ONE ticker from the phone chart.
// The iPhone shows it as a Live Activity (Lock Screen + Dynamic Island), the Android phone as one silent ongoing
// notification: last price, today's change and the distance to the member's nearest price alert.
//
// Who does what:
//   - the SHELL owns the surface, its staleness (a price always carries its own time) and its end;
//   - this module owns WHAT is watched: it starts the watch from the prices and alerts the page already holds,
//     feeds it while the app is open (at most one update every 5 s) and ends it;
//   - the SERVER keeps it current with the app closed once push is armed (api/services/app_live_activity.py,
//     dark behind APP_LIVE_ACTIVITY_ENABLED). The page registers the watch's push token there, exactly as it
//     registers the phone's push token. It asks GET /api/app/live-activity/available first (always 200), so a
//     dark server is an answer, never a failed request in the log.
//
// ⛔ Nothing here widens what is shown: the watch gets the same price, change and time the row on screen shows, and
//    the member's own alert level. Stocks and ETFs only: a currency pair carries a data credit the Lock Screen has
//    no room for, and a ratio or a breadth series has no single quote.
// In a browser, the desktop app and an older phone app every bridge call answers null: nothing is drawn or sent.
import {
  endLiveWatch, getLiveWatchState, hasNativeCapability, startLiveWatch, updateLiveWatch,
} from './nativeBridge'
import { sessionState } from './marketClock/marketClock'

export const AVAILABLE_URL = '/api/app/live-activity/available'
export const REGISTER_URL = '/api/app/live-activity/register'
export const UNREGISTER_URL = '/api/app/live-activity/unregister'
/** The shell applies at most one update every 5 s; the page does not send more often than that either. */
export const MIN_FEED_MS = 5000

const TICKER = /^[A-Z][A-Z0-9.-]{0,9}$/
// A currency pair by its shape (lib/cryptoPairs PAIR_SHAPE + isPairShaped, restated so this small module does not
// pull that one's data layer into the shell's lazy chunk; lockScreenWatch.test.js holds the two equal).
const PAIR = /^[A-Z0-9]{1,20}USD$/

/** A plain stock or ETF ticker: never a currency pair, a ratio (QQQ/SPY), an index series ($SPX) or a breadth name. */
export function canWatchSymbol(sym) {
  return typeof sym === 'string' && TICKER.test(sym) && !(sym.length > 5 && PAIR.test(sym))
}

/** True in a phone app that can show a watch at all. */
export const lockScreenWatchSupported = () => hasNativeCapability('live-activity')

/** Prices move (pre-market, the session, after hours). Overnight, weekends and holidays there is nothing to watch. */
export function marketsOpen(now = new Date()) {
  try {
    const s = sessionState(now)
    return !!(s.isOpen || s.isPremarket || s.isExtended)
  } catch {
    return true // an unreadable clock never hides the control
  }
}

/**
 * What the watch shows from one live-price row ({ price, change_pct, updated_at | observed_at, market_closed }),
 * or null when the row is not a live price. `asOf` is the price's OWN time in unix seconds (the row's, when it
 * carries one), never later than now.
 */
export function watchQuote(row, nowMs = Date.now()) {
  if (!row || row.market_closed || row.stale) return null
  const last = Number(row.price)
  if (!Number.isFinite(last) || !(last > 0)) return null
  const now = Math.floor(nowMs / 1000)
  let asOf = now
  const t = Number(row.updated_at ?? row.observed_at)
  if (Number.isFinite(t) && t > 1e9) asOf = Math.min(now, Math.floor(t > 1e11 ? t / 1000 : t))
  const out = { last, asOf }
  const chg = Number(row.change_pct)
  if (row.change_pct != null && Number.isFinite(chg)) out.changePct = chg
  return out
}

/**
 * The member's nearest ARMED price alert on the symbol that the price has not reached yet:
 * { level, levelKind: 'above' | 'below' }, or null. A trendline alert is left out (its level moves with time).
 */
export function nearestAlert(alerts, sym, last) {
  if (!Array.isArray(alerts) || !(last > 0)) return null
  let best = null
  for (const a of alerts) {
    if (!a || a.sym !== sym || !a.is_active) continue
    if (a.alert_type && a.alert_type !== 'price') continue
    const level = Number(a.target_price)
    const levelKind = a.direction === 'above' ? 'above' : a.direction === 'below' ? 'below' : null
    if (!levelKind || !Number.isFinite(level) || !(level > 0)) continue
    if (levelKind === 'above' ? last >= level : last <= level) continue
    const distance = Math.abs(level - last)
    if (!best || distance < best.distance) best = { level, levelKind, distance }
  }
  return best ? { level: best.level, levelKind: best.levelKind } : null
}

/** The words for why a watch cannot start (the shell's reason, or the page's own). '' = nothing to say. */
export function watchRefusal(reason) {
  if (reason === 'disabled') return 'Lock Screen updates are switched off for UCT in this phone\'s settings.'
  if (reason === 'permission') return 'Allow notifications for UCT to keep a ticker on the Lock Screen.'
  if (reason === 'closed') return 'Markets are closed. Start a watch when they open.'
  if (reason === 'price') return 'No live price for this symbol yet. Try again in a moment.'
  if (reason === 'signed_out') return 'Sign in to keep a ticker on the Lock Screen.'
  return reason ? 'The watch did not start. Try again.' : ''
}

// ---- the running watch (one per phone), as the page knows it ---------------------------------------------------

const IDLE = Object.freeze({ active: false, id: '', symbol: '' })
let _watch = IDLE
const _subs = new Set()
let _fedAt = 0                 // when the last update was handed to the shell (ms)
let _level = null              // the level the watch (and the server) was last told about
let _serverCanPush = null      // null = not asked on this page load

function set(next) {
  if (next.active === _watch.active && next.id === _watch.id && next.symbol === _watch.symbol) return
  _watch = next.active ? Object.freeze({ active: true, id: next.id, symbol: next.symbol }) : IDLE
  for (const fn of [..._subs]) { try { fn() } catch { /* a subscriber never breaks the store */ } }
}

/** useSyncExternalStore pair: the running watch ({ active, id, symbol }). */
export const subscribeWatch = (fn) => { _subs.add(fn); return () => { _subs.delete(fn) } }
export const getWatch = () => _watch

/** Ask the shell what is running (after a reload, a resume, or an end the page did not make). */
export async function refreshWatch() {
  const s = await getLiveWatchState()
  set(s?.active && s.id && s.symbol ? { active: true, id: s.id, symbol: s.symbol } : IDLE)
  return _watch
}

async function post(url, body, fetchImpl) {
  try {
    const r = await fetchImpl(url, {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })
    return !!r?.ok
  } catch {
    return false
  }
}

async function serverCanPush(fetchImpl) {
  if (_serverCanPush !== null) return _serverCanPush
  try {
    const r = await fetchImpl(AVAILABLE_URL, { credentials: 'same-origin' })
    _serverCanPush = !!(r?.ok && (await r.json())?.available)
  } catch {
    _serverCanPush = false
  }
  return _serverCanPush
}

/**
 * Tell the server how to reach the running watch (its push token) and what it watches. A no-op, with no request
 * beyond the one availability question per page load, while the server's side is dark, before the shell has a
 * token, and when nothing is running. Never throws.
 */
export async function registerWatchPush(fetchImpl = fetch) {
  if (!(await serverCanPush(fetchImpl))) return false
  const s = await getLiveWatchState()
  if (!s?.active || !s.id || !s.push?.token) return false
  const body = { id: s.id, symbol: s.symbol, ...s.push }
  if (s.endsAt) body.endsAt = s.endsAt
  if (_level) { body.level = _level.level; body.levelKind = _level.levelKind }
  return post(REGISTER_URL, body, fetchImpl)
}

/** The watch is over: the server stops pushing to it. Only when the server said it pushes at all. */
export async function unregisterWatchPush(id, fetchImpl = fetch) {
  if (_serverCanPush !== true || !id) return false
  return post(UNREGISTER_URL, { id }, fetchImpl)
}

const sameLevel = (a, b) => (a?.level ?? null) === (b?.level ?? null) && (a?.levelKind ?? null) === (b?.levelKind ?? null)

/**
 * Start watching `sym` from the row and alerts the page already holds. { ok } or { ok: false, reason } (a reason
 * `watchRefusal` has words for). Replaces a watch that is running: one at a time.
 */
export async function startWatch(sym, row, alerts, { fetchImpl = fetch, nowMs = Date.now() } = {}) {
  if (!lockScreenWatchSupported() || !canWatchSymbol(sym)) return { ok: false, reason: 'symbol' }
  if (!marketsOpen(new Date(nowMs))) return { ok: false, reason: 'closed' }
  const quote = watchQuote(row, nowMs)
  if (!quote) return { ok: false, reason: 'price' }
  const level = nearestAlert(alerts, sym, quote.last)
  const before = _watch
  const r = await startLiveWatch({ symbol: sym, ...quote, ...(level || {}) })
  if (!r?.active || !r.id) return { ok: false, reason: r?.reason || 'failed' }
  if (before.active && before.id !== r.id) unregisterWatchPush(before.id, fetchImpl)
  _level = level
  _fedAt = nowMs
  set({ active: true, id: r.id, symbol: sym })
  registerWatchPush(fetchImpl) // not awaited: the watch is already on the Lock Screen
  return { ok: true }
}

/** The member stops the watch from the page. */
export async function stopWatch({ fetchImpl = fetch } = {}) {
  const id = _watch.id
  await endLiveWatch('stopped')
  _level = null
  set(IDLE)
  unregisterWatchPush(id, fetchImpl)
  return true
}

/**
 * Feed the running watch one live-price row (and the member's current alerts). At most one update every
 * MIN_FEED_MS; a moved or deleted alert level rides the same update and is re-registered with the server.
 * Returns true when an update was sent.
 */
export async function feedWatch(row, alerts, { fetchImpl = fetch, nowMs = Date.now() } = {}) {
  if (!_watch.active || nowMs - _fedAt < MIN_FEED_MS) return false
  const quote = watchQuote(row, nowMs)
  if (!quote) return false
  const id = _watch.id
  const level = nearestAlert(alerts, _watch.symbol, quote.last)
  const moved = Array.isArray(alerts) && !sameLevel(level, _level)
  _fedAt = nowMs
  const patch = { ...quote }
  if (moved) Object.assign(patch, level || { level: null })
  const r = await updateLiveWatch(patch)
  if (moved) _level = level
  if (r && r.active === false) {
    // The shell ended it on this update (the level was reached, or its time is up).
    if (_watch.id === id) { set(IDLE); _level = null }
    unregisterWatchPush(id, fetchImpl)
    return true
  }
  if (moved) registerWatchPush(fetchImpl)
  return true
}

/**
 * The shell reports a change the page did not make: the watch got (or changed) its push token, or it ended (Stop on
 * the notification, a swipe on the Lock Screen, the level reached, its time).
 */
export function handleWatchChange(event, { fetchImpl = fetch } = {}) {
  if (!event) return
  if (event.type === 'token') { registerWatchPush(fetchImpl); return }
  if (event.type === 'ended') {
    if (event.id && event.id === _watch.id) { set(IDLE); _level = null }
    unregisterWatchPush(event.id, fetchImpl)
  }
}

/** Tests only: forget everything this module remembers. */
export function __resetLockScreenWatchForTest() {
  _watch = IDLE
  _subs.clear()
  _fedAt = 0
  _level = null
  _serverCanPush = null
}
