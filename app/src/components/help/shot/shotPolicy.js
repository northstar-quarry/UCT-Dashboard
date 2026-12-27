// Who gets a picture of the page with a report, and how (Release 3 spec B2, C1, C7; rulings R3-2, R3-3).
//   'none'    no picture row at all: a crash report, or pictures switched off on the server
//   'auto'    a picture is taken as the panel opens (the member sees it before anything is sent)
//   'button'  "Add a picture" stands where the picture would be
// Pure, in the panel's chunk, and it imports no capture code (shot/pageShot.js is a chunk of its own).
//
// ⛔ THE DEVICE MEMORY (C7) is the one thing this release writes to storage: how long this device's last two page
// pictures took and whether they finished. No page, no member, nothing typed. Without it a slow device would spend
// two seconds on every open.
import { safeSetItem } from '../../../lib/persistence/safeStorage'
import { MQ } from '../../../styles/breakpoints'

/** localStorage: { v: 1, runs: [{ ms, ok, at }] }, two runs at most, newest last. */
export const SHOT_MEMORY_KEY = 'uct.reportShot.v1'

/** Pages that show the member's own book: never pictured by themselves (the button still works there). */
export const PRIVATE_PREFIXES = ['/journal', '/journal-2-0', '/portfolio-heat', '/settings', '/community', '/admin', '/account']

/** By whole segment: '/journal-2-0/trade/9' is private, '/journalism' is not. */
export function isPrivatePath(pathname) {
  const path = String(pathname || '')
  return PRIVATE_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`))
}

/** A capture this fast has proved the device; a run older than this says nothing any more. */
export const PROVEN_MS = 2000
export const RUN_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000
const KEPT_RUNS = 2

const EMPTY = Object.freeze({ v: 1, runs: Object.freeze([]) })

function cleanRuns(runs) {
  if (!Array.isArray(runs)) return []
  const out = []
  for (const r of runs) {
    if (!r || typeof r !== 'object') continue
    const ms = Number(r.ms)
    const at = Number(r.at)
    if (!Number.isFinite(ms) || ms < 0 || !Number.isFinite(at) || at <= 0) continue
    out.push({ ms: Math.round(ms), ok: r.ok === true, at: Math.round(at) })
  }
  return out.slice(-KEPT_RUNS)
}

/** What this device remembers of its last page pictures. Never throws; an unreadable store reads as nothing. */
export function readShotMemory() {
  try {
    const raw = globalThis.localStorage?.getItem(SHOT_MEMORY_KEY)
    if (!raw) return EMPTY
    const parsed = JSON.parse(raw)
    if (!parsed || parsed.v !== 1) return EMPTY
    return { v: 1, runs: cleanRuns(parsed.runs) }
  } catch { return EMPTY }
}

/**
 * Remember one page capture: one that finished (ok true, its whole time) or one the clock stopped (ok false).
 * ⛔ Never for a capture that Send, Close, Cancel or Remove stopped, a load that failed, a failed self-check or a
 * thrown error: none of those says how fast the device is. Never throws.
 */
export function noteShot({ ms, ok } = {}) {
  try {
    const run = { ms: Math.max(0, Math.round(Number(ms) || 0)), ok: ok === true, at: Date.now() }
    const runs = [...readShotMemory().runs, run].slice(-KEPT_RUNS)
    safeSetItem(SHOT_MEMORY_KEY, JSON.stringify({ v: 1, runs }))
  } catch { /* a store that cannot be written changes nothing */ }
}

// ⛔ THE ENGINE DECIDES, never the name of a device or of an app. A picture of the page is taken by itself only in
// a Chromium engine, and that is asked of the engine alone: its brands, or "Chrome/" in what it calls itself.
// Every browser on a phone or a tablet from Apple runs on WebKit: it reports no brands and says "CriOS", "FxiOS" or
// "Version/… Safari" where a Chromium says "Chrome/", also when a tablet asks for the desktop site and calls itself
// a Mac. So "not Chromium" already answers the button for them, as it does for Safari on a Mac and for Firefox
// anywhere, and the desktop app and the Android app get exactly what any other Chromium gets. No platform is named
// here, so no app can drift from another by this rule (tests/test_platform_branch_parity.py).
export const isChromium = (nav) => {
  const brands = nav?.userAgentData?.brands
  if (Array.isArray(brands) && brands.some((b) => /chromium/i.test(String(b?.brand || '')))) return true
  return /Chrome\//.test(String(nav?.userAgent || ''))
}
/** A value the browser does not report counts as fine. */
const atMost = (value, limit) => { const n = Number(value); return Number.isFinite(n) && n > 0 && n <= limit }

/**
 * First match wins.
 *   kind      'problem' | 'idea' | 'question'
 *   crash     the report comes from the error screen
 *   pathname  the page's path
 *   width     the window's width
 *   coarse    the main pointer is a finger
 *   nav       the browser's navigator (userAgent, userAgentData, connection, hardwareConcurrency, deviceMemory)
 *   mem       readShotMemory()
 *   now       Date.now()
 *   server    what GET /api/auth/reports/options answered for "picture": 'auto' | 'button' | 'off'. Until it has
 *             answered, or when it failed, anything else: the mode is then never 'auto'.
 */
export function shotMode({ kind, crash, pathname, width, coarse = false, nav = null, mem = null, now = Date.now(), server = 'auto' } = {}) {
  if (server === 'off' || crash) return 'none'
  if (kind !== 'problem') return 'button'            // an idea or a question: the button, never by itself
  if (isPrivatePath(pathname)) return 'button'
  if (server !== 'auto') return 'button'
  const runs = (Array.isArray(mem?.runs) ? mem.runs : []).filter((r) => r && now - r.at < RUN_MAX_AGE_MS).slice(-KEPT_RUNS)
  if (runs.length === KEPT_RUNS) {
    if (runs.every((r) => r.ok && r.ms < PROVEN_MS)) return 'auto'      // it has proved itself here
    if (runs.every((r) => !r.ok)) return 'button'                       // stopped twice in a row
  }
  const w = Number(width) || 0
  if (w <= 640) return 'button'
  if (!isChromium(nav)) return 'button'               // by engine alone: see isChromium
  if (nav?.connection?.saveData === true) return 'button'
  const small = w <= 1024 || coarse === true
  if (small && (atMost(nav?.hardwareConcurrency, 4) || atMost(nav?.deviceMemory, 4))) return 'button'
  return 'auto'
}

/** What shotMode reads from this window, apart from the kind and the server's answer. Never throws. */
export function shotInputs(win = typeof window !== 'undefined' ? window : null) {
  let coarse = false
  try { coarse = !!win?.matchMedia?.(MQ.coarsePointer)?.matches } catch { coarse = false }
  return {
    pathname: String(win?.location?.pathname || ''),
    width: Number(win?.innerWidth) || 0,
    coarse,
    nav: win?.navigator || null,
    mem: readShotMemory(),
    now: Date.now(),
  }
}
