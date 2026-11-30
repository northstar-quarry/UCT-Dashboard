// Keeps the Charts workspace mounted while a board or widget is popped out, so changing page in
// the main window no longer closes the windows on the other monitors.
//
// It renders inside Layout's <main>, directly before the routed page, exactly where the /charts
// route element used to sit: the workspace's DOM position is unchanged and there is no wrapper.
// The /charts route itself now renders nothing (`ChartsRouteSlot`); this is the only mount.
//
// ⛔ With nothing popped it behaves exactly as the route did: mounted on /charts, gone on any other
// page. The hold only starts while it is ALREADY mounted (the latch below), because a portal window
// can also belong to something else (BreadthDrillModal) and must never mount a hidden workspace on
// a page that never had one.
//
// ⛔ State lives HERE, not in Layout, and is one primitive read from the registry, not a context
// object (a shared render loop froze navigation for 4.5 hours, rail in ChartsDeskHost.test.jsx).
import { Activity, Suspense, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useLocation } from 'react-router-dom'
import lazy from '../../utils/lazyWithRetry'
import { subscribePopouts, hasOpenPopouts, isDeskLaunchPending } from '../../lib/popoutRegistry'
import { importChartsWorkspace, loadedChartsWorkspace } from './chartsWorkspaceImporter'
import { chartsRouteKeepOn, KEPT_BOARD_HIDDEN_DISPOSE_MS, KEPT_BOARD_MAX_HIDDEN_MS } from './boardKeepAlive'

// ⭐ (2026-11-30, page switches: rig 46461779439) THE WORKSPACE OUTLIVES A ROUTE CHANGE. Leaving /charts unmounted it, and
// every return rebuilt the whole board: text at ~300 ms, five charts' canvases only at 3.4-4.1 s, long tasks to 347 ms.
// Where the board keep-alive is on (boardKeepAlive.js: its device and memory rules, '0' the opt-out), the workspace a
// member has opened stays mounted after they leave, in <Activity mode="hidden">: every effect of it disconnected (no
// stream, poll, timer or frame loop runs), its board's visibility handle 'hidden' so its charts keep their instances
// (StockChart), and a return SHOWS it. It goes (its handles disposed, so the kept charts' teardowns run) after
// KEPT_BOARD_MAX_HIDDEN_MS away, or KEPT_BOARD_HIDDEN_DISPOSE_MS with the page itself hidden. `uct.chartsRouteKeep` = '0'
// turns it off (boardKeepAlive.js chartsRouteKeepOn). With a pop-out open the desk hold below applies instead (the
// workspace stays live for its windows).

// ⭐ `loaded`: once App.jsx's boot prefetch has landed, the workspace renders in the shell's first commit
// rather than behind a fallback and React's 300 ms reveal throttle (ChartsDeskHost.firstCommit.test.jsx)
const ChartsWorkspace = lazy(importChartsWorkspace, { loaded: loadedChartsWorkspace })

// Case-insensitive because React Router's matching is: /Charts resolves to the /charts route.
const isChartsPath = (pathname) => /^\/charts\/?$/i.test(pathname)

/** The /charts route element: routing still resolves, and the host owns what shows. */
export function ChartsRouteSlot() { return null }

export default function ChartsDeskHost({ fallback = null, routeKeep = null }) {
  const { pathname } = useLocation()
  const windowOpen = useSyncExternalStore(subscribePopouts, hasOpenPopouts)
  // Desktop app only: the desk has records to bring back. Hidden here until the windows exist.
  const launchPending = useSyncExternalStore(subscribePopouts, isDeskLaunchPending)
  const onCharts = isChartsPath(pathname)
  const [held, setHeld] = useState(false)
  // (2026-11-30) the route keep: read once; `kept` = the workspace was opened and is kept for a return
  const [keepOn] = useState(() => (routeKeep == null ? chartsRouteKeepOn() : !!routeKeep))
  const [kept, setKept] = useState(false)
  if (keepOn && onCharts && !kept) setKept(true)
  const desk = held && windowOpen
  // hidden behind another page, no pop-out window needing it live: the route keep
  const routeHidden = kept && !onCharts && !launchPending && !desk
  const mounted = onCharts || launchPending || desk || kept
  // Adjusting state during render (not an effect) so the workspace is never rendered once more on
  // a page it no longer belongs to. Settles in one pass: `held` only ever follows `mounted`.
  if (held !== (onCharts || launchPending || desk)) setHeld(onCharts || launchPending || desk)
  // the workspace's teardown of what a hidden board keeps (its boards' handles: the kept charts), set by the workspace
  const disposeRef = useRef(null)
  // a kept workspace goes after KEPT_BOARD_MAX_HIDDEN_MS away, or KEPT_BOARD_HIDDEN_DISPOSE_MS with the page hidden
  useEffect(() => {
    if (!routeHidden) return undefined
    const drop = () => { try { disposeRef.current?.() } catch { /* a teardown never blocks the drop */ } disposeRef.current = null; setKept(false) }
    const age = setTimeout(drop, KEPT_BOARD_MAX_HIDDEN_MS)
    let pageT = null
    const onVis = () => {
      if (document.hidden) { if (pageT == null) pageT = setTimeout(drop, KEPT_BOARD_HIDDEN_DISPOSE_MS) }
      else if (pageT != null) { clearTimeout(pageT); pageT = null }
    }
    document.addEventListener('visibilitychange', onVis)
    onVis()
    return () => { clearTimeout(age); if (pageT != null) clearTimeout(pageT); document.removeEventListener('visibilitychange', onVis) }
  }, [routeHidden])
  // the host itself leaving (sign-out, a shell without routes) with a workspace kept HIDDEN: its kept charts go too (a
  // shown workspace's own effects tear it down as before)
  const routeHiddenRef = useRef(routeHidden)
  routeHiddenRef.current = routeHidden
  useEffect(() => () => { if (routeHiddenRef.current) { try { disposeRef.current?.() } catch { /* gone */ } } }, [])
  // the workspace's board handle says hidden BEFORE the commit that hides it (an <Activity> hide tears effects down before
  // it renders the hidden subtree): written here, in this render, through the workspace's registered hook
  const lastRouteHiddenRef = useRef(false)
  if (routeHidden !== lastRouteHiddenRef.current) {
    lastRouteHiddenRef.current = routeHidden
    try { disposeRef.current?.setRouteHidden?.(routeHidden) } catch { /* the workspace's own render writes it too */ }
  }
  if (!mounted) return null
  return (
    <Suspense fallback={onCharts ? fallback : null}>
      <Activity mode={routeHidden ? 'hidden' : 'visible'}>
        <ChartsWorkspace hidden={!onCharts && !routeHidden} routeHidden={routeHidden} disposeRef={disposeRef} />
      </Activity>
    </Suspense>
  )
}
