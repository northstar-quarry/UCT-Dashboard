// app/src/alerts2/ringClaim.js — one ring per alert across tabs (browser tabs and the desktop app's tabs share this
// origin's storage). The first tab to claim a feed row plays its sound; every other tab stays quiet for it.
// The check-and-set runs inside a Web Lock where the browser has one, so two tabs polling in the same instant cannot
// both win. Claims older than a day are dropped, so the record stays small.
const KEY = 'uct.alerts2.rung.v1'
const DAY = 24 * 3600 * 1000

function checkAndSet(id, now) {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '{}')
    const map = raw && typeof raw === 'object' ? raw : {}
    for (const k of Object.keys(map)) if (!(now - map[k] < DAY)) delete map[k]
    if (map[id]) { localStorage.setItem(KEY, JSON.stringify(map)); return false }
    map[id] = now
    localStorage.setItem(KEY, JSON.stringify(map))
    return true
  } catch {
    return true            // no storage: this tab cannot know about the others, and a ring beats silence
  }
}

/** Resolves true for the one tab that should ring for feed row `id`. */
export function claimRing(id, now = Date.now()) {
  const k = String(id)
  const locks = typeof navigator !== 'undefined' ? navigator.locks : null
  if (locks?.request) return locks.request('uct-alert-ring', () => checkAndSet(k, now)).catch(() => checkAndSet(k, now))
  return Promise.resolve(checkAndSet(k, now))
}
