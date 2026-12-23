// app/src/lib/scrollMemo.js — where the member was in each page, kept across a reload and an app the OS killed
// (top-tier audit #3, web part).
//
// Layout already remembers each history entry's scroll in memory, so Back lands where the member was. That memory died
// with the page: a reload, or iOS killing the app in the background (the shell then reopens the last page, Lane S),
// put the member back at the top. This keeps the same numbers in localStorage for TTL_MS:
//   * by history entry key (a reload keeps history.state, so the same entry finds its own number), and
//   * by path (a cold start opens the page in a NEW entry; the newest number for that path within TTL_MS wins).
// Writes are in memory on scroll and reach storage only on flush (the page hiding, a route change), so scrolling
// never touches storage. A full or blocked storage loses the memory, never the page.

const KEY = 'uct.scrollMemo.v1'
export const TTL_MS = 30 * 60 * 1000
export const MAX_ENTRIES = 40

let cache = null
let dirty = false

function store() {
  try { return typeof localStorage !== 'undefined' ? localStorage : null } catch { return null }
}

function load() {
  if (cache) return cache
  let v = null
  try { v = JSON.parse(store()?.getItem(KEY) || 'null') } catch { v = null }
  cache = v && typeof v === 'object' && !Array.isArray(v) ? v : {}
  return cache
}

/** Record `y` for the history entry `key` on `path` (in memory; `flushScrollMemo` writes it). */
export function rememberScroll(key, path, y, now = Date.now()) {
  if (!key || typeof path !== 'string' || !Number.isFinite(y)) return
  const m = load()
  delete m[key] // re-inserted last: object key order is the recency order
  m[key] = { y: Math.max(0, Math.round(y)), p: path, t: now }
  dirty = true
}

/** Write the memory to storage, newest MAX_ENTRIES kept. */
export function flushScrollMemo() {
  if (!dirty) return
  dirty = false
  const m = load()
  const keys = Object.keys(m)
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_ENTRIES))) delete m[k]
  try { store()?.setItem(KEY, JSON.stringify(m)) } catch { /* full or blocked: the memory is lost, not the page */ }
}

/**
 * The scroll to restore for history entry `key` on `path`, or 0. The entry's own number first; unless `keyOnly`, the
 * newest number recorded for the same path within TTL_MS (a cold start opens the page in a new entry).
 */
export function savedScroll(key, path, { keyOnly = false, now = Date.now() } = {}) {
  const m = load()
  const withinTtl = (e) => e && typeof e === 'object' && now - e.t < TTL_MS && e.t <= now + 1000
  const own = key ? m[key] : null
  if (withinTtl(own) && own.p === path) return own.y > 0 ? own.y : 0
  if (keyOnly) return 0
  let best = null
  for (const k of Object.keys(m)) {
    const e = m[k]
    if (withinTtl(e) && e.p === path && (!best || e.t >= best.t)) best = e
  }
  return best && best.y > 0 ? best.y : 0
}

/** Test seam: forget the in-memory copy (the next read loads storage again). */
export function __resetScrollMemo() { cache = null; dirty = false }

// No key listener here: raw key listeners go through the shortcut registry (keyListenerCensus.test.js). A key that
// scrolls during a retry is at worst held back until the retry ends (`frames` frames, only while the page is still
// too short to reach `y`); pointer, touch and wheel, the ways a member scrolls, stop it at once.
// SCROLL_TOP_EVENT is the iOS status-bar tap (lib/statusBarTap.js): no finger reaches the page, so the tap tells the
// scroller itself, and a restore still retrying gives the page up to the member's tap.
export const SCROLL_TOP_EVENT = 'uct:scrolltop'
const STOP_EVENTS = ['touchstart', 'wheel', 'pointerdown', SCROLL_TOP_EVENT]

/**
 * Put `el` back at `y`, retrying each frame while the page is still growing tall enough to hold it (a list still
 * loading), for at most `frames` frames. Stops at once when the member touches, scrolls or taps the status bar (never fights them),
 * or when `alive()` turns false (a new page). Returns a stop function.
 */
export function restoreScroll(el, y, { frames = 60, alive = () => true } = {}) {
  let n = 0
  let id = 0
  let stopped = false
  const stop = () => {
    if (stopped) return
    stopped = true
    if (id && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(id)
    for (const t of STOP_EVENTS) el.removeEventListener(t, stop)
  }
  for (const t of STOP_EVENTS) el.addEventListener(t, stop, { passive: true })
  const step = () => {
    id = 0
    if (stopped || !alive()) { stop(); return }
    el.scrollTop = y
    if (Math.abs(el.scrollTop - y) > 2 && ++n < frames && typeof requestAnimationFrame === 'function') id = requestAnimationFrame(step)
    else stop()
  }
  step()
  return stop
}
