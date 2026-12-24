// The desktop app's "Recent tickers" (Windows Jump List, Lane DK 2026-12-23): the tickers the member VIEWED on the
// Charts board, newest first, handed to the shell through setQuickActionSymbols (lib/nativeBridge.js), the same call
// the phone chart makes for its home-screen quick actions. A ticker counts once it has stayed on screen DWELL_MS, so
// flicking down a list records where the member stopped, not every row passed. Kept in localStorage so the list
// survives a reload; sign-out (nativeBridge.forgetAppMember -> setQuickActionSymbols([])) drops it in desktopBridge.js,
// which owns the key, and a ticker still waiting then never lands. A no-op outside a desktop shell with
// `recent-symbols` (0.1.25+): no storage, no timer. Loaded with the Charts board only, never on first load.
import { DESKTOP_RECENTS_KEY as KEY, desktopRecentsEpoch, hasDesktopFeature, setDesktopRecentSymbols } from './desktopBridge'

export const DESKTOP_RECENT_CAP = 6
export const DWELL_MS = 1500
// The shell's own rule (uct-desktop shared/deep-links.ts cleanSymbol, the phones' UCTAppLinks.cleanSymbol): a ticker,
// never a ratio, an index ($IDX:) or an economic series (ECON:).
const TICKER = /^[A-Z][A-Z0-9.-]{0,9}$/

let timer = null
let pending = null

export function listDesktopTickers() {
  try {
    const arr = JSON.parse(localStorage.getItem(KEY) || '[]')
    return Array.isArray(arr) ? arr.filter((s) => typeof s === 'string' && TICKER.test(s)).slice(0, DESKTOP_RECENT_CAP) : []
  } catch {
    return []
  }
}

function commit(sym, epoch) {
  timer = null
  pending = null
  if (epoch !== desktopRecentsEpoch) return // signed out while it waited
  const next = [sym, ...listDesktopTickers().filter((s) => s !== sym)].slice(0, DESKTOP_RECENT_CAP)
  try { localStorage.setItem(KEY, JSON.stringify(next)) } catch { /* private mode: the shell still gets it */ }
  setDesktopRecentSymbols(next)
}

/** The board now shows `sym` (ChartsTitleSync). Counted after DWELL_MS unless another symbol replaces it first. */
export function noteDesktopTicker(sym) {
  // parity:counterpart the phone apps get the same list through quick-actions (pages/charts/mobile/MobileChartsApp.jsx -> setQuickActionSymbols)
  if (!hasDesktopFeature('recent-symbols')) return
  const s = typeof sym === 'string' ? sym.trim().toUpperCase() : ''
  if (s === pending) return
  if (timer) clearTimeout(timer)
  timer = null
  pending = null
  if (!TICKER.test(s) || listDesktopTickers()[0] === s) return
  pending = s
  const epoch = desktopRecentsEpoch
  timer = setTimeout(() => commit(s, epoch), DWELL_MS)
}

/** Forget the list and any waiting ticker, without telling the shell (tests; sign-out goes through desktopBridge). */
export function forgetDesktopTickers() {
  if (timer) clearTimeout(timer)
  timer = null
  pending = null
  try { localStorage.removeItem(KEY) } catch { /* nothing kept */ }
}
