/**
 * React.lazy wrapper with auto-reload on stale-chunk failure.
 *
 * After a redeploy, the frontend bundle ships with new content-hashed asset
 * filenames. If a user has the old HTML loaded and clicks something that
 * lazy-imports a chunk, the browser fetches the OLD hash → 404 → import()
 * rejects. The user is stuck on a route that won't load until they hard-refresh.
 *
 * This wrapper: on a chunk-load error, hard-reload the page so the browser
 * pulls fresh HTML pointing at the new chunks. If the retry also fails, the
 * error propagates to the error boundary instead of looping forever.
 *
 * One such reload per RELOAD_AGAIN_MS and tab. The mark is the TIME of the last one, and only time clears it: until
 * 2026-12-28 any part that loaded cleared it, so with ONE file that cannot be fetched (the server answers 500, a
 * network that drops it) every reload loaded the other parts, cleared the mark and reloaded again: 109 page loads in
 * 40 seconds. A later deploy's stale file still gets its own reload.
 *
 * Offline a file fails in the same words, and a reload would end on the browser's own "no internet" page: there the error
 * goes to the boundary, which waits for the connection (staleChunk.js recoverFromStaleChunk).
 *
 * Usage:
 *   import lazy from './utils/lazyWithRetry'
 *   const Page = lazy(() => import('./pages/Page'))
 */

import { lazy } from 'react'
import UpdateRequiredNotice from '../components/UpdateRequiredNotice'
import { shouldDeferReload, announceUpdateRequired } from '../lib/reloadGuard'
import { isStaleChunkError } from './staleChunk'

const RELOAD_FLAG = 'uct.chunk-reload-attempted'
const RELOAD_AGAIN_MS = 120_000

/** Did this tab reload itself for a stale file a moment ago? With storage blocked: is this page load itself a reload? */
function reloadedJustNow() {
  try {
    const at = Number(sessionStorage.getItem(RELOAD_FLAG))
    return at > 0 && Math.abs(Date.now() - at) < RELOAD_AGAIN_MS
  } catch {
    return globalThis.performance?.getEntriesByType?.('navigation')?.[0]?.type === 'reload'
  }
}

function isChunkLoadError(err) {
  if (!err) return false
  const msg = String(err.message || err.name || err)
  return /Failed to fetch dynamically imported module|Loading chunk|error loading dynamically imported module|ChunkLoadError|Importing a module script failed/i.test(msg)
}

export default function lazyWithRetry(importer, { loaded } = {}) {
  if (typeof loaded !== 'function') {
    // ⭐ (lane SP, 2026-12-23) It remembers its module: `Page.load()` is the importer, and once it has landed (a route
    // warm: a tab press, the idle warm, the boot prefetch), the first render takes the `loaded` path below and never
    // suspends, so the page draws on its first frame with no empty box and no reveal hold. Loading through React alone
    // behaves exactly as before.
    let mod = null
    const load = (...args) => importer(...args).then((m) => { mod = m; return m })
    const Page = lazyWithRetry(load, { loaded: () => mod })
    Page.load = load
    return Page
  }
  const retrying = retryingFactory(importer)
  // ⭐ `loaded()` (optional): the module when it has ALREADY loaded in this page, else null. Then React
  // is handed a thenable that resolves synchronously, so React.lazy marks itself resolved on the first
  // render and never suspends: no fallback is committed, and no reveal throttle follows it (react-dom
  // holds a Suspense retry's commit until 300 ms after the most recent fallback).
  return lazy(() => {
    const mod = loaded()
    if (!mod) return retrying()
    return { then: (resolve) => resolve(mod) }
  })
}

function retryingFactory(importer) {
  return async () => {
    try {
      return await importer()
    } catch (err) {
      // A reload would close the member's pop-out windows (or this IS one): resolve a stub so the
      // desk stays mounted, and let the toast ask. No flag is set, so the member's own reload works.
      // Deferred branch only: also the CSS-preload and MIME forms of a stale chunk (staleChunk.js).
      if ((isChunkLoadError(err) || isStaleChunkError(err)) && shouldDeferReload()) {
        announceUpdateRequired()
        return { default: UpdateRequiredNotice }
      }

      if (isChunkLoadError(err) && globalThis.navigator?.onLine !== false && !reloadedJustNow()) {
        try { sessionStorage.setItem(RELOAD_FLAG, String(Date.now())) } catch {}
        // Hard-reload to pick up new HTML with current asset hashes.
        window.location.reload()
        // Return a never-resolving promise so React doesn't try to render
        // anything else before the reload completes.
        return new Promise(() => {})
      }

      throw err
    }
  }
}

/**
 * Plain lazy() for sites that do not auto-reload: resolves the UpdateRequiredNotice stub ONLY when a
 * reload would close pop-out windows and the failure is a stale chunk. Anything else rethrows, so
 * with no pop-out open the boundary behaves exactly as with plain lazy().
 */
export function lazyDeferrable(importer) {
  return lazy(async () => {
    try {
      return await importer()
    } catch (err) {
      if (isStaleChunkError(err) && shouldDeferReload()) {
        announceUpdateRequired()
        return { default: UpdateRequiredNotice }
      }
      throw err
    }
  })
}

// Exported for tests
export { isChunkLoadError, RELOAD_FLAG, RELOAD_AGAIN_MS }
