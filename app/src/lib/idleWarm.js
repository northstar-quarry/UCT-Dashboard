// app/src/lib/idleWarm.js — split out of routePrefetch.js (lane SP) so the entry does not carry it.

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
