// app/src/lib/resumeRevalidate.js — coming back to the app refreshes what is on screen (lane SP, 2026-12-23).
//
// Focus revalidation is OFF app-wide (App.jsx SWR_CONFIG: it caused a refetch storm on every window focus), so a member
// who backgrounds the phone app at lunch came back to the morning's Today until they pulled to refresh (top-tier audit
// ROUND-3 §2.4). On a return to the foreground, when what is on screen was last read REFRESH_AFTER_MS or more ago (the
// page's first read or the last return's refresh), it revalidates the mounted SWR keys of Today, the watchlists and quotes (RESUME_PREFIXES) and asks the shared quote store for a poll.
//
// ⛔ REFRESH IN PLACE. It calls SWR's revalidate-only mutate (no data argument): what is on screen stays on screen while
// the new answer is fetched, nothing is cleared and nothing shows a skeleton. Only keys some mounted hook is reading are
// fetched (SWR revalidates through the mounted hooks), so a page that is not open costs nothing.
// ⛔ ONE REFRESH PER RETURN. The browser's visibilitychange, a back-forward-cache pageshow and the native shell's resume
// (bridge `onResume`) can all report the same return; the first one refreshes and resets the age, so the rest find fresh
// data. While offline it waits for `online`,
// and it waits RESUME_DELAY_MS after the return so iOS has its network back (a read sent in the first instant of a
// resume fails, and a failed read is what swaps a card for its error block).

export const REFRESH_AFTER_MS = 60_000
export const RESUME_DELAY_MS = 400

// The data a member reads on Today and on the lists: the Wire rundown, alerts and the alerts being watched, the
// watchlists (flagged and the member's own), the UCT 20, breadth, movers, catalysts, the pick-up card and quotes.
export const RESUME_PREFIXES = Object.freeze([
  '/api/rundown', '/api/alerts', '/api/watchlist-alerts', '/api/watchlists', '/api/leadership', '/api/uct20',
  '/api/breadth', '/api/movers', '/api/catalysts', '/api/me/places', '/api/live-prices',
])

/** Is this SWR key one a return should refresh? A key is a URL or an array whose first item is the URL. */
export function isResumeKey(key) {
  const url = Array.isArray(key) ? key[0] : key
  if (typeof url !== 'string') return false
  return RESUME_PREFIXES.some((p) => url === p || (url.startsWith(p) && /[?/]/.test(url[p.length])))
}

export function createResumeRevalidator({
  revalidate,
  pollQuotes = () => {},
  onResume = () => () => {},
  doc = typeof document !== 'undefined' ? document : null,
  win = typeof window !== 'undefined' ? window : null,
  now = () => Date.now(),
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id),
  online = () => (typeof navigator === 'undefined' || navigator.onLine !== false),
} = {}) {
  let lastRun = now() // the page's own first read counts as fresh
  let timer = null
  let waitingOnline = false
  let stopped = false

  function run() {
    timer = null
    if (stopped) return
    if (!online()) {
      if (!waitingOnline && win) { waitingOnline = true; win.addEventListener('online', onOnline) }
      return
    }
    lastRun = now()
    try { revalidate() } catch { /* a refresh never breaks the page */ }
    try { pollQuotes() } catch { /* same */ }
  }

  function onOnline() {
    waitingOnline = false
    if (win) win.removeEventListener('online', onOnline)
    if (!timer) timer = setTimer(run, RESUME_DELAY_MS)
  }

  /** A return to the foreground. Returns true when it scheduled a refresh. */
  function returned() {
    if (stopped || timer || waitingOnline) return false
    if (now() - lastRun < REFRESH_AFTER_MS) return false
    timer = setTimer(run, RESUME_DELAY_MS)
    return true
  }

  const onVisibility = () => {
    if (doc && doc.visibilityState === 'visible') returned()
  }
  const onPageShow = (e) => { if (e && e.persisted) returned() }

  if (doc) doc.addEventListener('visibilitychange', onVisibility)
  if (win) win.addEventListener('pageshow', onPageShow)
  let offResume = () => {}
  try { offResume = onResume(() => returned()) || (() => {}) } catch { /* no shell */ }

  function stop() {
    stopped = true
    if (timer) clearTimer(timer)
    if (doc) doc.removeEventListener('visibilitychange', onVisibility)
    if (win) { win.removeEventListener('pageshow', onPageShow); win.removeEventListener('online', onOnline) }
    try { offResume() } catch { /* gone */ }
  }
  return Object.assign(stop, { returned })
}
