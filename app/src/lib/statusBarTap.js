// The iOS status-bar tap (top-tier audit #11; uct-ios bridge v9, capability `status-bar-tap`). In Safari and every
// native iOS app a tap on the status bar scrolls the screen's list to its top. In the app the WebView's own scroll view
// never scrolls (the page scrolls `.main`, and a sheet scrolls its own body), so the shell sends the tap here
// (`onStatusBarTap`) and this scrolls the TOP-MOST scroller:
//   * an open sheet or modal (lib/topLayer.js `topmostCoveringLayer`): its scrolling body, `[data-sheet-body]` first,
//     else the first element inside it that scrolls; nothing at all when it has none (never `.main` behind a sheet);
//   * else `.main`, the app's scroller (Layout.jsx).
// Smooth, unless the member asked the phone for reduced motion. Before it moves, the scroller hears SCROLL_TOP_EVENT,
// so a scroll restore still retrying (lib/scrollMemo.js) stops, the same way it stops for a touch.
import { onStatusBarTap } from './nativeBridge'
import { SCROLL_TOP_EVENT } from './scrollMemo'
import { topmostCoveringLayer } from './topLayer'

const SCROLLS = /(auto|scroll|overlay)/
const MAX_SCAN = 2000

function scrolls(el) {
  if (!el || el.nodeType !== 1) return false
  if (el.scrollTop > 0) return true
  if (!(el.scrollHeight > el.clientHeight + 1)) return false
  try { return SCROLLS.test(getComputedStyle(el).overflowY) } catch { return false }
}

/** The element the tap scrolls: the top sheet's scroller, else `main`; null when a sheet is on top and nothing in it
 *  scrolls. */
export function tapScroller(main, layer = topmostCoveringLayer()) {
  if (!layer) return main || null
  for (const body of layer.querySelectorAll('[data-sheet-body]')) if (scrolls(body)) return body
  if (scrolls(layer)) return layer
  const all = layer.querySelectorAll('*')
  for (let i = 0; i < all.length && i < MAX_SCAN; i++) if (scrolls(all[i])) return all[i]
  return null
}

export function prefersReducedMotion() {
  try { return !!window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches } catch { return false }
}

/** Scroll `el` to its top: stop any restore first, then smooth (or instant under reduced motion). */
export function scrollToTop(el, { reducedMotion = prefersReducedMotion() } = {}) {
  if (!el) return false
  try { el.dispatchEvent(new Event(SCROLL_TOP_EVENT)) } catch { /* old engine: the scroll still happens */ }
  if (typeof el.scrollTo === 'function') el.scrollTo({ top: 0, behavior: reducedMotion ? 'auto' : 'smooth' })
  else el.scrollTop = 0
  return true
}

/** Subscribe to the shell's status-bar tap; `getMain()` returns `.main`. Returns the unsubscribe (a no-op outside the
 *  iOS app v9+). */
export function wireStatusBarTap(getMain) {
  return onStatusBarTap(() => { scrollToTop(tapScroller(getMain())) })
}
