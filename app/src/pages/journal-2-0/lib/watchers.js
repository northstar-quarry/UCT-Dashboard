// A watcher of sizes (ResizeObserver) or of what is on screen (IntersectionObserver) works for the window that made it, and says nothing
// while that window has nothing to draw. A board's widget can stand in a window of its own while its code runs in the page it came
// from: with the page's watchers a table there kept its columns and a picture its width when that window was made smaller, and both were
// cut off (2026-12-29). So a piece takes the watcher of the window it stands in. No other file of the Journal makes one
// (watchers.test.jsx).
export const watcherOf = (el, kind) => el?.ownerDocument?.defaultView?.[kind] || globalThis[kind]

function watch(kind, els, fn, how) {
  const all = (Array.isArray(els) ? els : [els]).filter(Boolean)
  const Watcher = watcherOf(all[0], kind)
  if (!all.length || typeof Watcher !== 'function') return null
  const seen = new Watcher(fn, how)
  all.forEach((el) => seen.observe(el))
  return () => seen.disconnect()
}

/** Tells `fn` when the element, or one of several, changes its size (a ResizeObserver's own words). Answers how to stop. */
export const watchSize = (els, fn) => watch('ResizeObserver', els, fn) || (() => {})

/** Tells `fn` when the element comes on screen or leaves it (an IntersectionObserver's own words; `how`: its options). Answers how to
 *  stop, or null where the browser cannot tell. */
export const watchSight = (els, fn, how) => watch('IntersectionObserver', els, fn, how)
