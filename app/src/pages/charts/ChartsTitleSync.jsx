// The Charts page's title names the symbol on screen: "Charts · QQQ — UCT Intelligence" (owner 2026-12-13, for the
// desktop app's tabs and the browser's). The symbol is linked group A, the board's main linked symbol (the one
// useChartsSym falls back to). Read from the board's own groupSymsStore by subscription, so a symbol switch
// re-renders nothing: this component renders null.
//
// ⛔ Only while the board is on screen on /charts. The workspace stays mounted on other pages (ChartsDeskHost);
// there `active` is false, nothing is written, and Layout's usePageTitle owns the title again.
// ⛔ Layout's own title effect (a parent, and later still when the page's code arrives) writes the plain
// "Charts — UCT Intelligence" after this one. So the <title> is watched: any rewrite while the board is on screen
// is put back to the symbol title (only when it differs, so it never loops).
import { useEffect } from 'react'
import { useInRouterContext, useLocation } from 'react-router-dom'
import { chartsTitle, isChartsSymbolTitle } from './chartsTitle'
import { APP_BRAND, titleForPath } from '../../surfaces/pageTitle.js'
import { setPlaceDetail } from '../../lib/places'
import { noteDesktopTicker } from '../../lib/desktopRecents'

const onChartsPath = () => {
  const p = typeof window !== 'undefined' ? window.location.pathname : ''
  return p === '/charts' || p.startsWith('/charts/')
}

function Sync({ store, active, routePath, tf = null }) {
  useEffect(() => {
    if (!active || !store || typeof store.subscribe !== 'function') return undefined
    const write = () => {
      let next
      // (2026-12-19) what the board SHOWS: a group swapped in the press shows its symbol before its write (groupSymsStore `shown`)
      if (onChartsPath()) {
        const sym = (typeof store.shown === 'function' ? store.shown() : store.get())?.A
        next = chartsTitle(sym)
        // Lane Y4: the chart on screen is the member's place ("NVDA 1D chart"), for their other devices (lib/places.js)
        setPlaceDetail(sym ? { path: '/charts', sym, tf: tf || null } : null)
        // Lane DK: the desktop app's Jump List "Recent tickers" (lib/desktopRecents.js; a no-op outside the app)
        if (sym) noteDesktopTicker(sym)
      }
      // Off /charts a symbol title must never stay up (a write that raced the page change): the page's own title.
      else if (isChartsSymbolTitle(document.title)) next = titleForPath(window.location.pathname, window.location.search) || APP_BRAND
      else return
      if (document.title !== next) document.title = next
    }
    write()
    const raf = requestAnimationFrame(write)
    const off = store.subscribe(write)
    const offShown = typeof store.subscribeShown === 'function' ? store.subscribeShown(write) : null
    const watch = typeof MutationObserver === 'function' && document.head ? new MutationObserver(write) : null
    watch?.observe(document.head, { subtree: true, childList: true, characterData: true })
    return () => {
      cancelAnimationFrame(raf)
      off()
      offShown?.()
      watch?.disconnect()
      // Leaving (board hidden, another page): hand the title back if it still names a symbol.
      if (!onChartsPath() && isChartsSymbolTitle(document.title)) document.title = titleForPath(window.location.pathname, window.location.search) || APP_BRAND
    }
  }, [store, active, routePath, tf])
  return null
}

// Inside a router, the route path re-runs the effect on every page change, so the right title goes up at once
// (no other title writer is guaranteed to run then). The workspace also renders without a router (tests).
function RoutedSync(props) {
  const { pathname } = useLocation()
  return <Sync {...props} routePath={pathname} />
}

export default function ChartsTitleSync(props) {
  return useInRouterContext() ? <RoutedSync {...props} /> : <Sync {...props} routePath="" />
}
