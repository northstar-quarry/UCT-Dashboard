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
import { Activity, Suspense, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useLocation } from 'react-router-dom'
import lazy from '../../utils/lazyWithRetry'
import { subscribePopouts, hasOpenPopouts, isDeskLaunchPending } from '../../lib/popoutRegistry'
import { importChartsWorkspace, loadedChartsWorkspace } from './chartsWorkspaceImporter'
import { SWRConfig } from 'swr'
import { isAppVisible } from '../../lib/deskVisibility'
import { boardKeepAliveMode, chartsRouteKeepOn, KEPT_BOARD_HIDDEN_DISPOSE_MS, KEPT_BOARD_MAX_HIDDEN_MS } from './boardKeepAlive'
import styles from './ChartsDeskHost.module.css'

// ⭐ (2026-11-30, page switches: rig 46461779439) THE WORKSPACE OUTLIVES A ROUTE CHANGE. Leaving /charts unmounted it, and
// every return rebuilt the whole board: text at ~300 ms, five charts' canvases only at 3.4-4.1 s, long tasks to 347 ms.
// Where the board keep-alive is on (boardKeepAlive.js: its device and memory rules, '0' the opt-out), the workspace a
// member has opened stays mounted after they leave, in <Activity mode="hidden">: every effect of it disconnected (no
// stream, poll, timer or frame loop runs), its board's visibility handle 'hidden' so its charts keep their instances
// (StockChart), and a return SHOWS it. It goes (its handles disposed, so the kept charts' teardowns run) after
// KEPT_BOARD_MAX_HIDDEN_MS away, or KEPT_BOARD_HIDDEN_DISPOSE_MS with the page itself hidden. `uct.chartsRouteKeep` = '0'
// turns it off (boardKeepAlive.js chartsRouteKeepOn). With a pop-out open the desk hold below applies instead (the
// workspace stays live for its windows).

// ⚡ (2026-11-30, the 40 ms scoreboard 46516651324: /uct-20 -> /charts 1,265 ms, first frame at +895 ms; /options-flow
// -> /charts 826 ms) A RETURN IS A FLIP, NOT A RECONNECT, IN THE LAYER MODE. Behind an <Activity>, showing the board IS
// reconnecting every effect under it: one 848 ms frame (the reveal's render 92 ms, its layout effects 85 ms, a setState
// in one of them flushing every passive effect in the same task: the bar store's re-subscribe re-hydrating 87 ms, the
// charts' updateChart 43 ms; forced style 96 ms; GC 217 ms). Where the board keep-alive is in its LAYER mode (the
// default: boardKeepAlive.js), the route keep now hides the workspace the way a kept layer board is hidden: it stays
// mounted and every effect stays connected, its wrapper is taken out of the page (fixed at the rect it had, size-
// contained, visibility hidden, inert, aria-hidden; laid out at its size), and its board's visibility handle says 'hidden', so every
// feed, poll, frame loop and shortcut of the board is PAUSED through the handle's contract (boardVisibility.js) and the
// workspace's own effects stand down on `routeHidden` (ChartsWorkspace: no measure, no pre-mount, no snapshot, no agent,
// no key handler, its URL door re-read on the return; its SWR reads poll only while shown, below). The return shows the
// wrapper again and sets the handle 'visible' in the commit that shows it: the feeds' catch-ups run in that task, so the
// first frame shows the CURRENT bars (#3457's rule), and nothing re-mounts. The <Activity> mode ('1') keeps the
// <Activity> route keep. `routeLayer` (tests) overrides the mode's choice.
// a kept workspace's own SWR reads (outside its board slots, which have their own) poll only while it is shown
const DESK_HOLD_STYLE = { display: 'contents' }

// ⭐ `loaded`: once App.jsx's boot prefetch has landed, the workspace renders in the shell's first commit
// rather than behind a fallback and React's 300 ms reveal throttle (ChartsDeskHost.firstCommit.test.jsx)
const ChartsWorkspace = lazy(importChartsWorkspace, { loaded: loadedChartsWorkspace })

// Case-insensitive because React Router's matching is: /Charts resolves to the /charts route.
const isChartsPath = (pathname) => /^\/charts\/?$/i.test(pathname)

/** The /charts route element: routing still resolves, and the host owns what shows. */
export function ChartsRouteSlot() { return null }

export default function ChartsDeskHost({ fallback = null, routeKeep = null, routeLayer = null }) {
  const { pathname } = useLocation()
  const windowOpen = useSyncExternalStore(subscribePopouts, hasOpenPopouts)
  // Desktop app only: the desk has records to bring back. Hidden here until the windows exist.
  const launchPending = useSyncExternalStore(subscribePopouts, isDeskLaunchPending)
  const onCharts = isChartsPath(pathname)
  const [held, setHeld] = useState(false)
  // (2026-11-30) the route keep: read once; `kept` = the workspace was opened and is kept for a return
  const [keepOn] = useState(() => (routeKeep == null ? chartsRouteKeepOn() : !!routeKeep))
  const [kept, setKept] = useState(false)
  // (2026-11-30) the layer mode's route keep: the workspace stays connected, paused through its board's handle
  const [layerKeep] = useState(() => keepOn && (routeLayer == null ? boardKeepAliveMode() === 'layer' : !!routeLayer))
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
  // the layer route keep's wrapper: the rect it had on /charts, read as it goes (the page it leaves is still laid out),
  // so the hidden workspace keeps its size (its charts keep their canvases, nothing is laid out again on the return)
  const wrapRef = useRef(null)
  const hiddenRectRef = useRef(null)
  const shownRef = useRef(!routeHidden)
  shownRef.current = !routeHidden
  // (a nested config inherits the root's cache: no provider here, offlineNeverStoresComputed reads it) App.jsx's own
  // isVisible, and the workspace shown
  const swrValue = useMemo(() => ({ isVisible: () => shownRef.current && isAppVisible() }), [])
  if (layerKeep && routeHidden && hiddenRectRef.current == null) {
    const r = wrapRef.current?.getBoundingClientRect?.()
    hiddenRectRef.current = r && r.width > 0 && r.height > 0 ? { top: r.top, left: r.left, width: r.width, height: r.height } : { top: 0, left: 0, width: 0, height: 0 }
  } else if (!routeHidden) hiddenRectRef.current = null
  if (!mounted) return null
  const workspace = <ChartsWorkspace hidden={!onCharts && !routeHidden} routeHidden={routeHidden} routeLayer={layerKeep} disposeRef={disposeRef} />
  if (layerKeep) {
    const rect = hiddenRectRef.current
    return (
      <Suspense fallback={onCharts ? fallback : null}>
        <SWRConfig value={swrValue}>
          <div
            ref={wrapRef}
            className={routeHidden ? styles.routeLayerHidden : onCharts ? styles.routeLayer : undefined}
            // the desk hold (a pop-out open, the workspace hidden by its own `hidden` prop): the wrapper takes no space
            style={routeHidden && rect ? { top: rect.top, left: rect.left, width: rect.width, height: rect.height } : onCharts ? undefined : DESK_HOLD_STYLE}
            inert={routeHidden}
            aria-hidden={routeHidden ? true : undefined}
            data-charts-route-hidden={routeHidden ? '' : undefined}
          >
            {workspace}
          </div>
        </SWRConfig>
      </Suspense>
    )
  }
  return (
    <Suspense fallback={onCharts ? fallback : null}>
      <Activity mode={routeHidden ? 'hidden' : 'visible'}>
        {workspace}
      </Activity>
    </Suspense>
  )
}
