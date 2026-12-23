// ─── Route chunk prefetch ────────────────────────────────────────────────────
// App.jsx wraps its whole <Routes> in ONE <Suspense>. So when a member clicks a
// section whose chunk is not already in memory, React unmounts the entire shell
// — sidebar and all — and paints the "Loading page" splash until the chunk
// lands. That splash IS the difference members feel between sections: a section
// visited earlier this session switches instantly because its module is already
// resolved, while a fresh one stalls.
//
// Measured on prod 2026-09-07 (warm cache, SPA navigation from /dashboard):
//   /uct-20        splash held  878 ms
//   /options-flow  splash held 1,235 ms, then a second "Loading flow data..."
//                  spinner, then content at 3,516 ms
//
// Warming the chunk on pointer/focus/touch intent closes the first gap: a human
// takes a few hundred ms between hovering a link and clicking it, and these
// chunks measure 85-180 ms, so by the time the click lands lazy() resolves
// without suspending and the shell never blanks.
//
// ⛔ Best-effort, never a gate. An unregistered href warms nothing, a route left
// on plain lazy() keeps today's behaviour, and every failure is swallowed —
// lazyWithRetry still owns the real load, and its stale-chunk reload must fire
// on the RENDER path, not on this warm.

// ⭐ BUTTONS TOO (lane SP, 2026-12-23): the phone tab bar and the More sheet are <button>s that call navigate(), so a
// listener that only knew `a[href]` never warmed the page a member was about to open: every first tab switch waited
// for its chunk (top-tier audit ROUND-3 §2.4). A button names its page with `data-prefetch-route="/path"`.

// Longest registered prefix wins, so /calendar/mystocks warms MyStocksHub
// rather than Calendar. Returns the KEY, not the importer, so callers can dedupe
// on it.
export function importerKeyFor(importers, pathname) {
  let best = null
  for (const key of importers.keys()) {
    if (pathname === key || pathname.startsWith(key + '/')) {
      if (!best || key.length > best.length) best = key
    }
  }
  return best
}

// Pull the in-app path out of an anchor, or null if this link is not something
// we should (or can) warm.
export function routeHrefFrom(anchor) {
  if (!anchor) return null
  const named = anchor.getAttribute && anchor.getAttribute('data-prefetch-route')
  if (named != null) return named[0] === '/' && named[1] !== '/' ? named.replace(/[?#].*$/, '') : null
  // Opens somewhere else — warming this tab's module graph buys nothing.
  const target = anchor.getAttribute && anchor.getAttribute('target')
  if (target && target !== '_self') return null
  const href = anchor.getAttribute && anchor.getAttribute('href')
  // In-app absolute paths only. "//host" is protocol-relative, i.e. external.
  if (!href || href[0] !== '/' || href[1] === '/') return null
  return href.replace(/[?#].*$/, '')
}

export function createRoutePrefetcher(importers, {
  getConnection,
  // A pointer crossing a link on its way somewhere else is not intent. The
  // sidebar is a vertical rail, so a sweep from top to bottom enters every
  // item in it — warming on the bare pointerover would pull several MB of
  // chunks the member never asked for, competing with the page they ARE on.
  // A short dwell separates 'passed over' from 'aiming at'; pointing at a
  // target and clicking it takes a human 200 ms+, so this costs no head start.
  dwellMs = 60,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  const warmed = new Set()
  const loading = new Map() // key -> the warm's promise, so an idle warm can wait for one before starting the next
  let pending = null

  function prefetch(pathname) {
    try {
      const key = importerKeyFor(importers, pathname)
      if (!key || warmed.has(key)) return false
      warmed.add(key)
      // The path rides along: an importer may warm what that address renders inside its page (the Journal index).
      const p = importers.get(key)(pathname)
      // A failed warm must not poison the entry: forget it so a later hover (or
      // the render path's own lazyWithRetry) is free to try the import again.
      if (p && p.catch) p.catch(() => { warmed.delete(key); loading.delete(key) })
      loading.set(key, p)
      return true
    } catch {
      return false // never let a prefetch break boot or navigation
    }
  }

  // The path this event is aimed at, or null if it is not a warmable in-app link
  // or the member's connection says don't.
  function targetPath(event) {
    // Don't spend a member's metered or slow connection on a page they may not
    // open. `navigator.connection` is Chromium-only, so absence means proceed.
    const conn = getConnection ? getConnection() : null
    if (conn && (conn.saveData || /(^|-)2g$/.test(conn.effectiveType || ''))) return null
    const t = event && event.target
    const anchor = t && typeof t.closest === 'function' ? t.closest('a[href],[data-prefetch-route]') : null
    return routeHrefFrom(anchor)
  }

  // Keyboard focus and touch are already deliberate — warm immediately.
  function handleIntent(event) {
    const path = targetPath(event)
    if (path) prefetch(path)
  }

  // Hover is only intent once it holds still. Cancelled by handleIntentEnd when
  // the pointer moves on, so a sweep warms nothing.
  function handleHover(event) {
    const path = targetPath(event)
    if (!path) return
    handleIntentEnd()
    pending = { path, id: setTimer(() => { pending = null; prefetch(path) }, dwellMs) }
  }

  function handleIntentEnd() {
    if (!pending) return
    clearTimer(pending.id)
    pending = null
  }

  // The promise of the warm that covers this path (started now if it was not), or null when nothing covers it.
  function warm(pathname) {
    prefetch(pathname)
    const key = importerKeyFor(importers, pathname)
    return key ? loading.get(key) || null : null
  }

  return { prefetch, warm, handleIntent, handleHover, handleIntentEnd, warmed }
}

// pointerover (not pointerenter) so ONE delegated listener sees every link;
// capture so a link that stops propagation still warms; passive so this can
// never delay scrolling or the click itself.
export function attachRoutePrefetch(doc, prefetcher) {
  if (!doc || !doc.addEventListener) return () => {}
  const opts = { capture: true, passive: true }
  const wiring = [
    ['pointerover', prefetcher.handleHover],
    ['pointerout', prefetcher.handleIntentEnd],
    ['focusin', prefetcher.handleIntent],
    ['touchstart', prefetcher.handleIntent],
    // A press is already a decision (mouse, pen, and the touch a browser reports as a pointer).
    ['pointerdown', prefetcher.handleIntent],
  ]
  for (const [e, fn] of wiring) doc.addEventListener(e, fn, opts)
  return () => { for (const [e, fn] of wiring) doc.removeEventListener(e, fn, opts) }
}

// ─── Remembered modules ──────────────────────────────────────────────────────
// A warm is only half the win. React.lazy calls its factory on the first render and suspends on the promise it gets,
// even when that module finished loading seconds ago, so the page's Suspense commits its empty box and react-dom
// then holds the reveal for 300 ms (chartsWorkspaceImporter.js measured it for Charts). Remembering the module lets
// lazyWithRetry's `loaded` hand it over synchronously: a warmed page renders on the tap's first frame.
export function rememberModule(importer) {
  let mod = null
  return {
    load: (...args) => importer(...args).then((m) => { mod = m; return m }),
    loaded: () => mod,
  }
}

// ─── Idle warm ───────────────────────────────────────────────────────────────
// After the first paint, the pages a member is most likely to open next are warmed one at a time while the phone is
// idle, so even the FIRST tab tap finds its module in hand. Never on Save-Data or a 2g connection, never while the
// app is hidden, one import at a time (each waits for the last), and every failure is swallowed like any warm.
export function idleWarm(prefetcher, paths, {
  getConnection = () => (typeof navigator !== 'undefined' ? navigator.connection : null),
  idle = (fn) => (typeof requestIdleCallback === 'function'
    ? requestIdleCallback(fn, { timeout: 4000 })
    : setTimeout(fn, 1500)),
  doc = typeof document !== 'undefined' ? document : null,
} = {}) {
  let stopped = false
  const queue = [...paths]
  const slow = () => {
    const c = getConnection ? getConnection() : null
    return !!(c && (c.saveData || /(^|-)2g$/.test(c.effectiveType || '')))
  }
  const onVisible = () => {
    if (doc.visibilityState === 'hidden') return
    doc.removeEventListener('visibilitychange', onVisible)
    next()
  }
  function next() {
    if (stopped || !queue.length || slow()) return
    idle(() => {
      if (stopped) return
      // Backgrounded (a hidden tab, the app behind another): wait to be seen again rather than poll.
      if (doc && doc.visibilityState === 'hidden') { doc.addEventListener('visibilitychange', onVisible); return }
      let p = null
      try { p = prefetcher.warm(queue.shift()) } catch { /* a warm never breaks anything */ }
      Promise.resolve(p).catch(() => {}).then(next)
    })
  }
  next()
  return () => { stopped = true; if (doc) doc.removeEventListener('visibilitychange', onVisible) }
}

// The app's one prefetcher (App.jsx sets it), so a component can ask for an idle warm without importing App.jsx.
let appPrefetcher = null
export function setAppPrefetcher(prefetcher) { appPrefetcher = prefetcher }
/** Idle-warm these app paths with the app's prefetcher; returns the stop. A no-op until App.jsx has set one. */
export function idleWarmRoutes(paths, opts) {
  return appPrefetcher ? idleWarm(appPrefetcher, paths, opts) : () => {}
}
