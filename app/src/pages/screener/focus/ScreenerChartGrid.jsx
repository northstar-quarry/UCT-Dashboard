import { useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import usePreferences from '../../../hooks/usePreferences'
import { WorkspaceContext } from '../../charts/WorkspaceContext'
import MultiChartGrid from '../../charts/grid/MultiChartGrid'
import MultiChartMenu from '../../charts/grid/MultiChartMenu'
import { LAYOUTS, parseLayoutId } from '../../charts/grid/gridLayouts'
import useDrillWorkspace from '../../breadth/drill/drillWorkspace'
import useScreenerGrid, { fitLayout, isGridLayout, DEFAULT_GRID_LAYOUT, PHONE_GRID_LAYOUT } from './useScreenerGrid'
import styles from './FocusScreener.module.css'
import { registerShortcuts } from '../../command/shortcutRegistry'
import { modalLayerOpen } from '../../../lib/topLayer'

// The Charts view: the screen's results on the /charts Multi-Chart grid (Finviz's Charts view,
// TC2000's flip grid). The grid is the real MultiChartGrid, in a workspace host built like the
// breadth drill's, so every cell is a /charts grid cell: timeframes, styles, the shared settings
// gear, maximise, the theme. useScreenerGrid decides which results are on the board.
//
// The layout control IS the /charts grid-size popover (MultiChartMenu, owner 12-04: the size matrix and
// Groups mode, nothing else), with Groups hidden: a group would replace the results. The sync choices
// a member already saved here (SYNC_KEY) still apply; they have no switch until they get a new home.
const LAYOUT_KEY = 'uct.screener.gridLayout'
const SYNC_KEY = 'uct.screener.gridSync'
const MENU_FEATURES = { groups: false }
const readLS = (k, d) => { try { return localStorage.getItem(k) ?? d } catch { return d } }
const writeLS = (k, v) => { try { localStorage.setItem(k, v) } catch { /* private mode */ } }
const readSync = () => {
  try {
    const v = JSON.parse(readLS(SYNC_KEY, 'null'))
    return { crosshair: !!v?.crosshair, timeRange: !!v?.timeRange }
  } catch { return { crosshair: false, timeRange: false } }
}
const layoutLabel = id => LAYOUTS.find(l => l.id === id)?.label || parseLayoutId(id).id.replace('x', '×')
const fmtN = v => Number(v || 0).toLocaleString('en-US')

function useFit(ref, on) {
  const [fit, setFit] = useState(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!on || !el) return undefined
    const read = () => { if (el.clientWidth && el.clientHeight) setFit(fitLayout(el.clientWidth, el.clientHeight)) }
    read()
    const Observer = el.ownerDocument.defaultView?.ResizeObserver // its own window's, for a list in one
    if (!Observer) return undefined
    let timer = null // a widget being dragged bigger gets its charts when it is let go
    const seen = new Observer(() => { clearTimeout(timer); timer = setTimeout(read, 250) })
    seen.observe(el)
    return () => { clearTimeout(timer); seen.disconnect() }
  }, [ref, on])
  return fit
}

// `own`: the grid is one list on a board (workspace/ResultsWidget.jsx). { layout, onLayout(id | null) }: its own size,
// or as many charts as fit; `to`: the stock on its colour; onPick(ticker): a chart was pressed; `keys`: PageDown and
// PageUp are for this list; `end`: what else stands in its bar.
export default function ScreenerChartGrid({ rows, total, hasMore, onLoadMore, resetKey, phone = false, own = null }) {
  const { prefs } = usePreferences()
  const chartsTheme = prefs?.charts_theme || 'default'
  const [layoutId, setLayoutId] = useState(() => {
    const v = readLS(LAYOUT_KEY, DEFAULT_GRID_LAYOUT)
    return isGridLayout(v) ? v : DEFAULT_GRID_LAYOUT
  })
  const keepOwn = own?.onLayout
  const onLayout = useCallback(id => { if (!isGridLayout(id)) return; if (keepOwn) { keepOwn(id); return } setLayoutId(id); writeLS(LAYOUT_KEY, id) }, [keepOwn])
  const host = useRef(null)
  const fit = useFit(host, !!own)
  const chosen = own ? (isGridLayout(own.layout) ? own.layout : null) : layoutId
  const [sync, setSync] = useState(readSync)
  const onSync = useCallback(next => { setSync(next); writeLS(SYNC_KEY, JSON.stringify(next)) }, [])
  const grid = useScreenerGrid({ rows, hasMore, onLoadMore, resetKey, onLayout, sync, onSync, to: own?.to, layoutId: phone ? PHONE_GRID_LAYOUT : chosen || fit || '1x1' })

  // The menu closes on a click outside it or Escape, as the /charts header menus do.
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef(null)
  const closeMenu = useCallback(() => setMenuOpen(false), [])
  useEffect(() => {
    if (!menuOpen) return undefined
    const onDown = e => { if (!menuRef.current?.contains(e.target)) setMenuOpen(false) }
    document.addEventListener('mousedown', onDown, true)
    // A modal layer above the page (the palette, a settings dialog) owns Escape; otherwise the
    // menu closes and claims the press (window capture), so nothing else answers it.
    const offKeys = registerShortcuts({
      'screener.gridMenuClose': (e) => {
        if (modalLayerOpen()) return
        e.stopPropagation()
        setMenuOpen(false)
      },
    })
    return () => { document.removeEventListener('mousedown', onDown, true); offKeys() }
  }, [menuOpen])
  // On a board the chart under the pointer answers the keyboard, as on /charts: these charts take their turn.
  const me = useId()
  const { activeChartRef: turnRef } = useContext(WorkspaceContext) || {}
  const takeTurn = useCallback(() => { if (turnRef) turnRef.current = me }, [turnRef, me])
  const keysHere = useCallback(() => turnRef?.current === me, [turnRef, me])
  useEffect(() => () => { if (turnRef?.current === me) turnRef.current = null }, [turnRef, me])
  const workspace = useDrillWorkspace({ initialSym: rows[0]?.ticker || null, chartsTheme })

  // PageDown / PageUp turn the page from anywhere in the view, except while typing (a cell's
  // ticker search). The grid's own keys (timeframes, letters to search) are left alone.
  const { next, prev, canNext, canPrev } = grid
  const keys = !own || own.keys
  useEffect(() => (!keys ? undefined : registerShortcuts({
    'screener.gridPage': (e) => {
      const t = e.target
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return
      e.preventDefault()
      if (e.key === 'PageDown') { if (canNext) next() } else if (canPrev) prev()
    },
  })), [next, prev, canNext, canPrev, keys])

  const count = useMemo(() => {
    if (!grid.range) return 'No results'
    const of = total != null ? ` of ${fmtN(total)}` : ''
    return `${fmtN(grid.range.from)}–${fmtN(grid.range.to)}${of}`
  }, [grid.range, total])

  return (
    <div className={styles.gridView} data-testid="focus-chart-grid" onPointerEnter={own ? takeTurn : undefined}>
      <div className={styles.gridBar} data-own={own ? '' : undefined}>
        <span className={styles.gridCount} aria-live="polite">{count}</span>
        <button type="button" className={styles.btn} onClick={prev} disabled={!canPrev} aria-label="Previous charts">{own ? '‹' : '‹ Prev'}</button>
        <button type="button" className={styles.btn} onClick={next} disabled={!canNext} aria-label="Next charts">{own ? '›' : 'Next ›'}</button>
        <span className={styles.spacer} />
        {own?.end}
        {own && chosen && !phone && <button type="button" className={styles.btn} onClick={() => own.onLayout(null)}>Fit to size</button>}
        {!phone && (
          <div className={styles.gridMenu} ref={menuRef}>
            <button type="button" className={styles.btn} aria-haspopup="menu" aria-expanded={menuOpen}
              onClick={() => setMenuOpen(o => !o)} aria-label={own ? `Charts shown: ${chosen ? layoutLabel(chosen) : 'as many as fit'}` : undefined}>{`▦ ${chosen ? layoutLabel(chosen) : layoutLabel(grid.mc.state.layout)} ▾`}</button>
            {menuOpen && <MultiChartMenu mc={grid.mc} onClose={closeMenu} features={MENU_FEATURES} anchorRef={menuRef} alignRight />}
          </div>
        )}
      </div>
      <div className={styles.gridHost} ref={host}>
        {(!own || phone || chosen || fit) && (
          <WorkspaceContext.Provider value={workspace}>
            <MultiChartGrid mc={grid.mc} onCellPress={own?.onPick} keysHere={own ? keysHere : null} />
          </WorkspaceContext.Provider>
        )}
      </div>
    </div>
  )
}
