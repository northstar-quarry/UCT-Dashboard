// app/src/lib/memberSync.js — a change made on one device reaches the member's other open devices (Lane X2, 2026-12-20).
//
// Before this, every page read the member's preferences ONCE per load (`revalidateOnFocus: false` is deliberate, the
// 10/28 focus-write race), so a symbol, a drawing, the Today layout or a flag changed on the phone reached an open
// desktop only after a reload. Now an open page asks the server what changed — GET /api/auth/preferences/version, one
// indexed read under 200 bytes (api/services/member_sync.py) — on window focus, when the tab becomes visible, when the
// phone app comes back to the foreground (nativeBridge.onAppResume) and every 60 s while visible, and re-reads ONLY
// what changed:
//   * preference keys: GET /api/auth/preferences?keys=a,b (at most 16 per read), landed one key at a time through
//     usePreferences' own door (mergeIntoPreferenceCache), so the cache keeps its server tag and a read that began
//     earlier can never put the old value back;
//   * `@watchlists`: every mounted /api/watchlists* key revalidates;
//   * `@flagged`: the account's flags are read and laid under this device's unsent ops (flaggedStore.applyServerFlagged).
//
// ⛔⛔ NEVER OVER A LOCAL EDIT IN FLIGHT (the setPref rules of #5560 hold):
//   * a round is not landed while ANY preference write is open, held, waiting for the first read or failed and owed
//     (`preferenceWritesOpen()`); the counter is not advanced, so the next probe asks again;
//   * a key whose cached value changed while its re-read was on the wire is skipped: the change made here is newer;
//   * nothing is landed before the page's own first read has put the account's preferences in the cache;
//   * a flagged cache recorded as another account's is never touched (useFlagged's own sync owns it).
//
// ⛔ THE CHART NEVER MOVES BY ITSELF (owner decision D1): a remote change of the linked symbol lands in the cache like
// any key (app focus readers follow it), but the board on screen hydrates once, and ChartsWorkspace answers the
// REMOTE_FOCUS_EVENT dispatched here with a chip, "On your iPhone: AAPL · Switch".
import { mutate as swrMutate } from 'swr'
import { PREFS_URL, preferenceWritesOpen, mergeIntoPreferenceCache, beginPrefsOp, parsePref } from '../hooks/usePreferences'
import { isAppVisible, onDeskHiddenChange } from './deskVisibility'
import { onAppResume } from './nativeBridge'
import { flaggedOwner, applyServerFlagged } from '../hooks/flaggedStore'
import { REMOTE_FOCUS_EVENT } from './remoteFocus'

export const PROBE_URL = '/api/auth/preferences/version'
export const PROBE_EVERY_MS = 60000
export const FOCUS_KEY = 'charts_workspace_groups'
const MIN_GAP_MS = 1500           // focus + visibilitychange arrive together: one probe
const KEYS_PER_READ = 16          // the server's own cap on ?keys=
const FIRST_LOOKBACK_MS = 10000   // a page's first probe asks for everything since it loaded, minus clock skew
const RETRY_MS = [3000, 6000, 15000, 30000, 60000]

const isListKey = (k) => typeof k === 'string' && k.startsWith('/api/watchlists') && !k.startsWith('/api/watchlists/public')
// equal as stored, or the same JSON written with other spacing (a plain string that is not JSON compares as text)
const same = (a, b) => {
  if (a === b) return true
  const pa = parsePref(a, undefined)
  return pa !== undefined && JSON.stringify(pa) === JSON.stringify(parsePref(b, undefined))
}

/** Re-read `keys` and land each one whose cached value did not change meanwhile. true = done, false = try again. */
async function landPrefs(cache, keys, src, op) {
  const before = cache?.get?.(PREFS_URL)?.data
  if (!before || typeof before !== 'object') return false   // the page's own first read is not in yet
  const snap = {}
  for (const k of keys) snap[k] = before[k]
  let ans
  try {
    const r = await fetch(`${PREFS_URL}?keys=${encodeURIComponent(keys.join(','))}`)
    if (op.stale() || !r.ok) return false
    ans = await r.json()
    if (op.stale()) return false
  } catch {
    return false
  }
  if (!ans || typeof ans !== 'object') return false
  // ⛔ ONE guard, after the read: a write of this page open now (begun before the read or while it was on the wire) is
  // newer than anything the read brought; the round is not landed and the counter stays, so the next probe asks again
  if (preferenceWritesOpen()) return false
  for (const k of keys) {
    if (!Object.hasOwn(ans, k)) continue          // gone on the server: the next full read says so
    const raw = ans[k]
    const val = typeof raw === 'string' ? raw : JSON.stringify(raw)
    if (same(snap[k], val)) continue                // this device's own change, or nothing new
    let landed = false
    await mergeIntoPreferenceCache(k, () => {
      // ⛔ changed here while the read was on the wire: the change made here is newer and stays (the updater runs
      // inside SWR's cache update, so the cache read here is the value it replaces)
      if (cache.get(PREFS_URL)?.data?.[k] !== snap[k]) return undefined
      landed = true
      return val
    }, op)
    if (op.stale()) return false
    if (landed && k === FOCUS_KEY) {
      const sym = parsePref(val, null)?.A
      if (typeof sym === 'string' && sym) {
        try { window.dispatchEvent(new CustomEvent(REMOTE_FOCUS_EVENT, { detail: { sym: sym.toUpperCase(), src: src?.[k] || null } })) } catch { /* old engine */ }
      }
    }
  }
  return true
}

async function refreshFlagged(op) {
  const me = op.user
  if (me == null || flaggedOwner() !== String(me)) return true
  try {
    const r = await fetch('/api/watchlists/flagged')
    if (op.stale() || !r.ok) return false
    const j = await r.json()
    if (op.stale()) return false
    const items = Array.isArray(j?.items) ? j.items : null
    if (!items) return false
    applyServerFlagged(items.map((i) => i?.sym).filter(Boolean), me)
    return true
  } catch {
    return false
  }
}

/**
 * Start probing for this member. `cache` is SWR's cache (useSWRConfig().cache). Returns stop(). Test seams: `fetchImpl`
 * is not needed (global fetch), `origin` (the page's load time, ms) and `every` (the visible-interval).
 */
export function startMemberSync({ cache, origin, every = PROBE_EVERY_MS } = {}) {
  let v = null
  let stopped = false
  let inflight = null
  let lastAt = 0
  let retryTimer = null
  let retries = 0
  const loadedAt = Number.isFinite(origin) ? origin
    : (typeof performance !== 'undefined' && Number.isFinite(performance.timeOrigin) ? performance.timeOrigin : Date.now())

  const scheduleRetry = () => {
    if (stopped || retryTimer) return
    const ms = RETRY_MS[Math.min(retries, RETRY_MS.length - 1)]
    retries += 1
    retryTimer = setTimeout(() => { retryTimer = null; probe(true) }, ms)
  }

  async function round(op) {
    const q = v == null ? `at=${Math.max(0, Math.floor(loadedAt) - FIRST_LOOKBACK_MS)}` : `since=${v}`
    const r = await fetch(`${PROBE_URL}?${q}`)
    if (op.stale() || stopped) return
    if (r.status === 404) { stop(); return }       // MEMBER_SYNC_PROBE_ENABLED=0: stop asking until the next load
    if (!r.ok) { scheduleRetry(); return }
    const j = await r.json()
    if (op.stale() || stopped || !j || !Number.isInteger(j.v)) return
    const changed = Array.isArray(j.changed) ? j.changed.filter((k) => typeof k === 'string') : []
    const keys = changed.filter((k) => !k.startsWith('@'))
    let ok = true
    for (let i = 0; i < keys.length && ok; i += KEYS_PER_READ) {
      ok = await landPrefs(cache, keys.slice(i, i + KEYS_PER_READ), j.src, op)
      if (op.stale() || stopped) return
    }
    if (ok && changed.includes('@flagged')) ok = await refreshFlagged(op)
    if (op.stale() || stopped) return
    if (ok && changed.includes('@watchlists')) swrMutate(isListKey)
    if (!ok) { scheduleRetry(); return }            // the counter stays: the next probe asks for the same changes
    v = j.v
    retries = 0
    if (j.more) scheduleRetry()
  }

  function probe(force = false) {
    if (stopped || inflight) return inflight
    if (!isAppVisible()) return null
    const now = Date.now()
    if (!force && now - lastAt < MIN_GAP_MS) return null
    lastAt = now
    const op = beginPrefsOp()
    inflight = round(op).catch(() => { scheduleRetry() }).finally(() => { inflight = null })
    return inflight
  }

  const onVisible = () => { if (document.visibilityState === 'visible') probe() }
  const onFocus = () => probe()
  document.addEventListener('visibilitychange', onVisible)
  window.addEventListener('focus', onFocus)
  window.addEventListener('online', onFocus)
  const offResume = onAppResume(() => probe())
  // The desktop app's desk coming back (from the tray, or un-minimized). Its pages never see a visibilitychange (the shell
  // turns background throttling off), and the window's focus can reach the page BEFORE the desk's 'visible' does, when
  // probe() still refuses (isAppVisible false): without this the chip waited for the next minute's tick.
  const offDesk = onDeskHiddenChange((hidden) => { if (!hidden) probe() })
  const tick = setInterval(() => probe(), every)
  probe(true)

  function stop() {
    if (stopped) return
    stopped = true
    clearInterval(tick)
    if (retryTimer) clearTimeout(retryTimer)
    document.removeEventListener('visibilitychange', onVisible)
    window.removeEventListener('focus', onFocus)
    window.removeEventListener('online', onFocus)
    offResume()
    offDesk()
  }
  return Object.assign(stop, { probe: () => probe(true) })
}
