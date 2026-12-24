// app/src/lib/routePageKey.js
//
// THE ROUTED PAGE'S KEY (2026-11-30, page switches: rig 46461779439). The routed page under the shell is remounted per
// pathname (Layout keys its <Outlet> with this), as it always was; the SHELL is not (RouteErrorBoundary used to carry this
// key above <Routes>, so every navigation remounted the whole shell: Layout, its nav, its route <Suspense> and the Charts
// workspace host. A NEW <Suspense> boundary shows its fallback even inside a transition, so a switch to a page whose chunk
// was not loaded painted an empty <main> (BLANK), and the workspace kept for a return to /charts was thrown away).
//
// While a pop-out window is open the key stands still (a page whose board is on another monitor must not remount), and
// after the last window closes it stays until the next navigation, so the close does not remount the page.
//
// ONE PAGE WITH SEVERAL ADDRESSES (2026-12-23): the Journal's boards are one page, and each has its address
// (/journal/trades, /journal/calendar). While such a page is up it says so (`useOnePage`), and the key stands still
// from one of its addresses to another; leaving them for anything else is a change of page as ever. Without this every
// board opened rebuilt the page: its chart loaded again, Undo was forgotten, and a board just made was lost to the one
// that had been open.
import { useLayoutEffect, useState, useSyncExternalStore } from 'react'
import { useLocation } from 'react-router-dom'
import { subscribePopouts, hasOpenPopouts } from './popoutRegistry'

let onePage = null
const watchers = new Set()
const setOnePage = (next) => { if (next !== onePage) { onePage = next; watchers.forEach(fn => fn()) } }
const subscribeOnePage = (fn) => { watchers.add(fn); return () => { watchers.delete(fn) } }
const under = (prefix, pathname) => prefix !== null && (pathname === prefix || pathname.startsWith(`${prefix}/`))

/** The mounted page says every address at or under `prefix` is itself, for as long as `on`. */
export function useOnePage(prefix, on = true) {
  useLayoutEffect(() => {
    if (!on) return undefined
    setOnePage(prefix)
    return () => { if (onePage === prefix) setOnePage(null) }
  }, [prefix, on])
}

export function usePageKey() {
  const { pathname } = useLocation()
  const windowOpen = useSyncExternalStore(subscribePopouts, hasOpenPopouts)
  const prefix = useSyncExternalStore(subscribeOnePage, () => onePage)
  const [held, setHeld] = useState(null)
  let key = pathname
  let next = null
  if (windowOpen) {
    key = held ? held.key : pathname
    next = { key, lastPath: pathname }
  } else if (under(prefix, pathname) && (!held || under(prefix, held.lastPath))) {
    key = held ? held.key : pathname
    next = { key, lastPath: pathname }
  } else if (held && held.lastPath === pathname) {
    key = held.key
    next = held
  }
  // Adjusted during render, compared by value, so it settles in one pass.
  if (next?.key !== held?.key || next?.lastPath !== held?.lastPath) setHeld(next)
  return key
}
