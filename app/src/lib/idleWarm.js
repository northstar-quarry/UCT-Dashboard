// app/src/lib/idleWarm.js — the idle warm of the likely next tabs (lane SP). Off first load: it rides the lazy MemberSync
// leaf (signed in only), because the entry is the Notebook's first-open byte budget.
import { attachedPrefetcher, importerKeyFor } from '../routePrefetch'
import { MQ } from '../styles/breakpoints'
import { moreDoor, warmMore } from '../components/mobile/moreSheetDoor'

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
      try {
        // A function is a warm of its own (the More sheet's door); a path goes through the prefetcher's own
        // bookkeeping (routePrefetch.js prefetch), kept here so this can wait on the import.
        const path = queue.shift()
        const key = typeof path === 'function' ? null : importerKeyFor(prefetcher.importers, path)
        if (typeof path === 'function') p = path()
        else if (key && !prefetcher.warmed.has(key)) {
          prefetcher.warmed.add(key)
          p = prefetcher.importers.get(key)(path)
          if (p && p.catch) p.catch(() => { prefetcher.warmed.delete(key) })
        }
      } catch { /* a warm never breaks anything */ }
      Promise.resolve(p).catch(() => {}).then(next)
    })
  }
  next()
  return () => { stopped = true; if (doc) doc.removeEventListener('visibilitychange', onVisible) }
}

/** The tabs warmed while the phone is idle after the first paint: the next pages a member opens from Today. Not Charts:
 *  its chunk carries the chart engine (~2.8 MB compressed), which the charts work owns; a press on the Charts tab still
 *  warms it. Community is left to the press too (a 20 KB chunk, and its tab is dark until COMMUNITY_ENABLED). */
export const IDLE_WARM_PATHS = Object.freeze(['/journal', '/options-flow'])

/** Start the idle tab warm (the More sheet, then IDLE_WARM_PATHS) for a signed-in member on the touch tier (the tab bar is CSS-hidden on a desktop, which warms
 *  nothing). Skips the page the member is on. Returns the stop. */
export function startIdleTabWarm({
  prefetcher = attachedPrefetcher(),
  more = moreDoor,
  warmSheet = warmMore,
  pathname = typeof location !== 'undefined' ? location.pathname : '/',
  touch = () => { try { return window.matchMedia(MQ.touchDown).matches } catch { return false } },
  ...opts
} = {}) {
  if (!prefetcher || !touch()) return () => {}
  const paths = IDLE_WARM_PATHS.filter((p) => !(pathname === p || pathname.startsWith(p + '/')))
  // The More sheet first (components/mobile/moreDoor.js): a small chunk behind the tab every page shows. It is the SAME
  // queue, so the phone warms one thing at a time; the More tab's press still warms it too (Layout.jsx).
  return idleWarm(prefetcher, more.loaded() ? paths : [warmSheet, ...paths], opts)
}
