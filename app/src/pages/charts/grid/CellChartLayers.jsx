// app/src/pages/charts/grid/CellChartLayers.jsx
//
// ⚡ (2026-12-30) A MULTI CHART CELL'S CHART, WITH THE GRID'S HIDDEN ONE UNDER IT WHILE THIS CELL HAS IT (gridTypedLayer). `children` is the
// chart the cell would draw alone, handed over as an element: both layers get its props, each its own ticker. Whatever the cell hears
// from its chart, or tells it, goes to and from the FRONT layer only: the hidden one says nothing and writes nothing until it is shown.
import { useCallback, useContext, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import ErrorBoundary from '../../../components/ErrorBoundary'
import StableStockChart from '../../../components/chart/pane/StableStockChart'
import OlderBarsNote from '../../../components/chart/pane/OlderBarsNote'
import { useCellStats } from '../../../components/chart/pane/useCellChart'
import { SoloLayers, useSoloLayers } from '../../../components/chart/useSoloLayers'
import { boardHiddenNow, layerOwnHidden } from '../../../components/chart/boardVisibility'
import { AxisShareContext } from '../../../components/chart/axisFitContext'
import { noteChartFault } from '../chartFaults'
import { followRange } from './rangeSyncBus'
import { GRID_LAYER_SCOPE } from './gridTypedLayer'
import styles from './MultiChartGrid.module.css'

const SLOTS = [0, 1]
// its own ticker's, or its own callbacks': no part of how the charts look
const NOT_LOOK = new Set(['sym', 'nextEarningsHint', 'toolbarApiRef'])

/** One object for as long as everything the chart is drawn with stays the same (useSoloLayers `look`). */
function useLook(props) {
  const ref = useRef({ props: null })
  const was = ref.current.props
  const same = was && Object.keys({ ...was, ...props }).every((k) => NOT_LOOK.has(k) || typeof props[k] === 'function' || was[k] === props[k])
  if (!same) ref.current = { props }
  return ref.current
}

/** The timeframe a layer was COMMITTED at, written before its chart's own effects (it stands in front of it). */
function DrawnAt({ tf, at, i }) {
  useLayoutEffect(() => { at.current[i] = tf })
  return null
}

/** The grid's shared price-axis width (axisFitContext) for one layer: it follows the width, and asks for its own only while it is the front. */
function layerShare(share, layer, isFront) {
  if (!share) return null
  return {
    get: share.get,
    subscribe: share.subscribe,
    report: (id, w) => { layer.axis = { id, w }; if (isFront()) share.report(id, w) },
    changed: (id) => { layer.axis = null; if (isFront()) share.changed?.(id) },
    drop: (id) => { layer.axis = null; share.drop(id) },
  }
}

/** What layer `i` hears of the other cells: their crosshair and their moves, and nothing while it is hidden. */
function useLayerFeeds(i, { crosshairBus, rangeBus, sourceId, hiddenRef, handle, sym, layer, moved }) {
  const crosshair = useCallback((cb) => {
    if (!crosshairBus || !sym) return () => {}
    let drawn = false
    const off = crosshairBus.subscribe(({ sourceId: from, payload }) => {
      if (from === sourceId || boardHiddenNow(handle)) return
      drawn = payload != null
      cb(payload)
    })
    const offVis = handle.subscribe(() => { if (drawn && boardHiddenNow(handle)) { drawn = false; cb(null) } })
    return () => { offVis(); off() }
  }, [crosshairBus, sourceId, handle, sym])
  const range = useCallback((cb) => {
    if (!rangeBus || !sym) return () => {}
    const f = followRange(rangeBus, () => sourceId, (payload) => {
      if (layerOwnHidden(handle)) return
      cb(payload)
      moved(i)   // (the chart is silent about a move it was handed, and the hidden one is kept at the front's view)
    }, { isHidden: () => hiddenRef.current })
    layer.flush = f.flush
    return () => { f.off(); if (layer.flush === f.flush) layer.flush = null }
  }, [i, rangeBus, sourceId, hiddenRef, handle, sym, layer, moved])
  return { crosshair, range }
}

/** One layer's chart. (StableStockChart: a flip renders neither chart, whatever the cell hands down anew.) */
function LayerChart({ sym, headerCs, share, fallback, onError, mark, chart }) {
  const { nextEarningsHintDate } = useCellStats({ sym, headerCs, enabled: !!sym })
  return (
    <AxisShareContext.Provider value={share}>
      {mark}
      <div className={styles.cellLayer}>
        <ErrorBoundary resetKey={`${sym}|${chart.tf}`} onError={onError} fallback={fallback}>
          <StableStockChart {...chart} sym={sym} viewLockKey={null} nextEarningsHint={nextEarningsHintDate}
            settingsOverride={chart.settingsOverride} onSettingsPersist={chart.onSettingsPersist} />
        </ErrorBoundary>
      </div>
    </AxisShareContext.Provider>
  )
}

export default function CellChartLayers({
  layer: gridLayer, typing, cellId, member, headerCs, effectiveCs, crosshairBus, rangeBus, sourceId, hiddenRef, rangeFlushRef, fallback, children,
}) {
  const chart = children.props
  const { tf, toolbarApiRef } = chart
  const [has, setHas] = useState(false)
  useEffect(() => gridLayer.join(cellId, (on) => { setHas(on); if (!on) typing.end() }), [gridLayer, cellId, typing])

  // A new timeframe is drawn on screen first, and by the hidden chart when the page has time: until it is, what it says is not counted.
  const lateTf = useDeferredValue(tf)
  const drawnAt = useRef([null, null])
  const [counts] = useState(() => (i) => drawnAt.current[i] === drawnAt.current[1 - i])
  const look = useLook({ ...chart, effectiveCs })
  const layers = useSoloLayers({ sym: chart.sym, member, scope: GRID_LAYER_SCOPE, build: true, vis: has ? gridLayer.one : gridLayer.none, has, look, counts })
  const { front, handles, syms, viewChanged } = layers.db

  const live = useRef(null)
  live.current = { chart, viewChanged }
  const [isFront] = useState(() => (i) => !layerOwnHidden(handles[i]))
  const [moved] = useState(() => (i) => live.current.viewChanged?.(i))
  // each layer's own: what it said last, kept for the flip that shows it, and the callbacks it is given (the same ones for its life)
  const [own] = useState(() => SLOTS.map((i) => {
    const o = { api: null, tools: null, stats: null, pointed: false, axis: null, flush: null }
    o.toolbar = {
      get current() { return o.tools },
      set current(v) { o.tools = v; const ref = live.current.chart.toolbarApiRef; if (ref && isFront(i)) ref.current = v },
    }
    // (once a mount, and a flip needs a front that drew its bars: that one has told)
    o.onBarsReady = () => { if (isFront(i)) live.current.chart.onBarsReady?.() }
    o.onStats = (r) => { o.stats = r; if (isFront(i)) live.current.chart.onHeaderCustomStats?.(r) }
    // (a layer hidden with the pointer still on it takes its line off the other cells)
    o.onCrosshair = (p) => { if (p == null ? !o.pointed : !isFront(i)) return; o.pointed = p != null; live.current.chart.onCrosshairMove?.(p) }
    return o
  }))
  const share = useContext(AxisShareContext)
  const shares = useMemo(() => SLOTS.map((i) => layerShare(share, own[i], () => isFront(i))), [share, own, isFront])
  const feed = { crosshairBus, rangeBus, sourceId, hiddenRef, moved }
  const feeds = [
    useLayerFeeds(0, { ...feed, handle: handles[0], sym: syms[0], layer: own[0] }),
    useLayerFeeds(1, { ...feed, handle: handles[1], sym: syms[1], layer: own[1] }),
  ]
  useEffect(() => { rangeFlushRef.current = () => { for (const o of own) o.flush?.() }; return () => { rangeFlushRef.current = null } }, [rangeFlushRef, own])

  // A flip: the cell hears from the chart now in front what that one said while it was hidden, and the grid's column is asked for by it.
  const frontWas = useRef(front)
  useLayoutEffect(() => {
    if (frontWas.current === front) return
    frontWas.current = front
    const is = own[front], was = own[1 - front], cell = live.current.chart
    was.onCrosshair(null)
    if (is.axis) share?.report(is.axis.id, is.axis.w)
    if (was.axis) share?.drop(was.axis.id)   // (last: when it set the column, every chart on screen says anew what it needs)
    cell.onDateNavApi?.(is.api)
    if (is.stats) cell.onHeaderCustomStats?.(is.stats)
  }, [front, own, share])
  useLayoutEffect(() => {
    if (!toolbarApiRef) return undefined
    const o = own[front]
    toolbarApiRef.current = o.tools
    return () => { if (toolbarApiRef.current === o.tools) toolbarApiRef.current = null }
  }, [front, own, toolbarApiRef])

  /** The cell's callback `k`, while layer `i` is the front (none: none, the chart asks whether there is one). */
  const only = (i, k) => (chart[k] ? (...a) => { if (isFront(i)) live.current.chart[k]?.(...a) } : chart[k])
  const layerOf = (at, i) => {
    const o = own[i]
    const layerTf = at.front ? tf : lateTf
    return (
      <LayerChart sym={at.sym} headerCs={headerCs} share={shares[i]} fallback={fallback} mark={<DrawnAt tf={layerTf} at={drawnAt} i={i} />}
        onError={() => { if (isFront(i)) noteChartFault(cellId) }}   // (a hidden one that broke has no view to compare: the double buffer refuses it)
        chart={{
          ...chart, tf: layerTf, layerRenderNonce: at.nonce || undefined, noticeScope: `${chart.noticeScope}|${i}`,
          toolbarApiRef: toolbarApiRef ? o.toolbar : null,
          onSymbolChange: only(i, 'onSymbolChange'), onTfChange: only(i, 'onTfChange'), onSettingsPersist: only(i, 'onSettingsPersist'),
          onDateNavApi: (api) => { o.api = api; at.api(api); if (isFront(i)) live.current.chart.onDateNavApi?.(api) },
          onTimeRangeChange: (payload, how) => { at.onTimeRangeChange(); if (isFront(i)) live.current.chart.onTimeRangeChange?.(payload, how) },
          onBarsReady: o.onBarsReady,
          onHeaderCustomStats: chart.onHeaderCustomStats ? o.onStats : null,
          onCrosshairMove: chart.onCrosshairMove ? o.onCrosshair : null,
          subscribeCrosshair: feeds[i].crosshair, subscribeTimeRange: feeds[i].range,
        }} />
    )
  }
  return (
    <>
      <SoloLayers layers={layers}>{layerOf}</SoloLayers>
      <OlderBarsNote settings={effectiveCs} noticeScope={`${chart.noticeScope}|${front}`} />
    </>
  )
}
