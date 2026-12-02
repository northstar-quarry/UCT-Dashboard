// ── CHART MARGIN HANDLES (owner 12-01, TC2000 parity) ─────────────────────────
//
// Three on-chart drag handles that set the member's chart margins and SAVE them as chart settings, so the
// view stays locked where the member put it across every symbol, timeframe and layout switch (owner, verbatim:
// "every time i flip charts or anything it reverts back to where it was"):
//
//   ◀ TOP     on the price axis at the highest candle's edge   → `scaleTime.topMargin`    (% of the price pane)
//   ◀ BOTTOM  on the price axis at the lowest candle's edge    → `scaleTime.bottomMargin` (% of the price pane)
//   ▲ RIGHT   on the time axis at the newest candle            → `scaleTime.rightMargin`  (bars to the price axis)
//
// Drag = live preview, release = save. Double-click a handle = back to Auto for that margin.
//
// ⭐ POSITIONS ARE WRITTEN TO THE DOM, NEVER THROUGH REACT STATE. They follow every pan, zoom and crosshair move,
// and the chart's switch budget is 40 ms: a React render per mouse move on a 23k-line host is exactly the cost
// that budget exists to keep out. One rAF-throttled `place()` reads the chart and moves three elements.
//
// ⭐ THE HANDLES SHOW WHAT THE CHART IS DOING, NOT WHAT IS SAVED. The vertical handles sit at the price scale's
// LIVE `scaleMargins` (so after a plain axis drag they still mark the candles' real band) and the right handle at
// the time scale's live `scrollPosition()`. Grabbing one therefore starts from the picture on screen.

import { useEffect, useLayoutEffect, useRef } from 'react'
import { marginFromPointer, gapFromPointer } from './chartMarginGeometry'
// ⛔ The chart's ONE frame chain: a hover may keep at most one animation frame request pending per page
// (StockChart.hoverFrames.test.jsx, the wheel's late arrival). Never a private requestAnimationFrame here.
import { sharedRaf, sharedCaf } from './adaptiveFrameLoop'

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))

export default function ChartMarginHandles({
  styles, chartRef, containerRef, candleSeriesRef, mainPriceScale, ready,
  topPct, bottomPct, gapBars, onVerticalStart, onCommit,
}) {
  const layerRef = useRef(null)
  const topRef = useRef(null)
  const botRef = useRef(null)
  const gapRef = useRef(null)
  const gapLabelRef = useRef(null)
  const guideRef = useRef(null)
  const dragRef = useRef(null)      // { which, ... } while a handle is held
  const placeRef = useRef(() => {})
  const saved = useRef({ topPct, bottomPct, gapBars })
  useLayoutEffect(() => { saved.current = { topPct, bottomPct, gapBars } })

  // Geometry of the candles' pane and the plot, in px relative to the layer (= the wrapper).
  const geom = () => {
    const chart = chartRef.current, el = containerRef.current, layer = layerRef.current
    if (!chart || !el || !layer) return null
    try {
      const host = layer.offsetParent || layer.parentElement
      const hr = host.getBoundingClientRect(), cr = el.getBoundingClientRect()
      const ox = cr.left - hr.left, oy = cr.top - hr.top
      const ts = chart.timeScale()
      const plotW = ts.width()
      const axisW = chart.priceScale('right').width() || 0
      const timeH = ts.height() || 0
      // The candles' OWN pane, never "the first pane" (a pane can sit above Price: see `_measureViewLock`).
      let paneTop = 0, paneH = 0
      const pane = candleSeriesRef.current?.getPane?.()
      if (pane) {
        paneH = pane.getHeight()
        const idx = pane.paneIndex?.() ?? 0
        const panes = chart.panes?.() || []
        for (let i = 0; i < idx && i < panes.length; i++) paneTop += panes[i].getHeight() + 1
      } else {
        paneH = cr.height - timeH
      }
      const sm = mainPriceScale()?.options?.()?.scaleMargins || { top: 0.1, bottom: 0.1 }
      const barSpacing = ts.options().barSpacing
      const scrollPos = ts.scrollPosition()
      return { ox, oy, plotW, axisW, timeH, paneTop, paneH, chartH: cr.height, sm, barSpacing, scrollPos, ts }
    } catch { return null }
  }

  const place = () => {
    const g = geom()
    const t = topRef.current, b = botRef.current, r = gapRef.current
    if (!t || !b || !r) return
    if (!g || !(g.paneH > 8) || !(g.axisW > 0)) { layerRef.current?.setAttribute('data-off', ''); return }
    layerRef.current.removeAttribute('data-off')
    const d = dragRef.current
    const top = d?.which === 'top' ? d.value : g.sm.top
    const bot = d?.which === 'bottom' ? d.value : g.sm.bottom
    const x = g.ox + g.plotW
    t.style.transform = `translate(${x}px, ${g.oy + g.paneTop + top * g.paneH}px)`
    b.style.transform = `translate(${x}px, ${g.oy + g.paneTop + (1 - bot) * g.paneH}px)`
    const gap = d?.which === 'gap' ? d.value : g.scrollPos
    const gx = g.plotW - (Number.isFinite(gap) ? gap : 0) * g.barSpacing - g.barSpacing / 2
    r.style.transform = `translate(${g.ox + clamp(gx, 0, g.plotW)}px, ${g.oy + g.chartH - g.timeH}px)`
    const s = saved.current
    t.toggleAttribute('data-set', s.topPct != null)
    b.toggleAttribute('data-set', s.bottomPct != null)
    r.toggleAttribute('data-set', s.gapBars != null)
    if (gapLabelRef.current) gapLabelRef.current.textContent = String(Math.max(0, Math.round(gap || 0)))
    const guide = guideRef.current
    if (guide) {
      if (d && d.which !== 'gap') {
        const y = d.which === 'top' ? top * g.paneH : (1 - bot) * g.paneH
        guide.setAttribute('data-show', '')
        guide.style.width = `${g.plotW}px`; guide.style.height = '0px'
        guide.style.transform = `translate(${g.ox}px, ${g.oy + g.paneTop + y}px)`
        guide.removeAttribute('data-vert')
      } else if (d && d.which === 'gap') {
        guide.setAttribute('data-show', '')
        guide.style.width = '0px'; guide.style.height = `${g.chartH - g.timeH}px`
        guide.style.transform = `translate(${g.ox + clamp(gx, 0, g.plotW)}px, ${g.oy}px)`
        guide.setAttribute('data-vert', '')
      } else {
        guide.removeAttribute('data-show')
      }
    }
  }

  useLayoutEffect(() => { placeRef.current = place })

  // Follow the chart: pan / zoom / resize, and any pointer move over it (a plain price-axis drag changes the margins
  // with no chart event). ⛔ NOT `subscribeCrosshairMove`: StockChart's crosshair fan-out has exactly two subscribers
  // (the legend's and the hovered-bar recorder's), and engine/__tests__/legendFromDefinitions pins that count.
  useEffect(() => {
    if (!ready) return undefined
    const chart = chartRef.current
    if (!chart) return undefined
    let raf = 0
    const schedule = () => { if (!raf) raf = sharedRaf(() => { raf = 0; placeRef.current() }) }
    let ts
    try { ts = chart.timeScale() } catch { return undefined }
    try { ts.subscribeVisibleLogicalRangeChange(schedule) } catch { /* */ }
    try { ts.subscribeSizeChange(schedule) } catch { /* */ }
    const host = layerRef.current?.parentElement
    host?.addEventListener('pointerenter', schedule)
    host?.addEventListener('pointermove', schedule, { passive: true })
    schedule()
    return () => {
      if (raf) sharedCaf(raf)
      try { ts.unsubscribeVisibleLogicalRangeChange(schedule) } catch { /* */ }
      try { ts.unsubscribeSizeChange(schedule) } catch { /* */ }
      host?.removeEventListener('pointerenter', schedule)
      host?.removeEventListener('pointermove', schedule)
    }
  }, [ready, chartRef])

  // A saved value changed (settings dialog, another tab): re-place once.
  useEffect(() => {
    if (!ready) return undefined
    const id = sharedRaf(() => placeRef.current())
    return () => sharedCaf(id)
  }, [ready, topPct, bottomPct, gapBars])

  const begin = (which) => (e) => {
    if (e.button !== 0) return
    const g = geom()
    if (!g) return
    e.preventDefault(); e.stopPropagation()
    try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* */ }
    if (which !== 'gap') onVerticalStart?.()
    dragRef.current = { which, value: which === 'top' ? g.sm.top : which === 'bottom' ? g.sm.bottom : g.scrollPos, moved: false }
    layerRef.current?.setAttribute('data-dragging', which)
    placeRef.current()
  }

  const move = (e) => {
    const d = dragRef.current
    if (!d) return
    const g = geom()
    if (!g) return
    e.preventDefault(); e.stopPropagation()
    const host = layerRef.current.offsetParent || layerRef.current.parentElement
    const hr = host.getBoundingClientRect()
    if (d.which === 'gap') {
      const v = gapFromPointer(e.clientX - hr.left - g.ox, g.plotW, g.barSpacing)
      if (v == null || v === d.value) return
      d.value = v; d.moved = true
      try { g.ts.scrollToPosition(v, false) } catch { /* */ }
    } else {
      const other = d.which === 'top' ? g.sm.bottom : g.sm.top
      const v = marginFromPointer(d.which, e.clientY - hr.top - g.oy - g.paneTop, g.paneH, other)
      if (v == null) return
      d.value = v; d.moved = true
      const next = d.which === 'top' ? { top: v, bottom: g.sm.bottom } : { top: g.sm.top, bottom: v }
      try { mainPriceScale()?.applyOptions({ autoScale: true, scaleMargins: next }) } catch { /* */ }
    }
    placeRef.current()
  }

  const end = (e) => {
    const d = dragRef.current
    if (!d) return
    dragRef.current = null
    layerRef.current?.removeAttribute('data-dragging')
    try { e.currentTarget.releasePointerCapture(e.pointerId) } catch { /* */ }
    if (d.moved) {
      if (d.which === 'gap') onCommit?.('rightMargin', Math.round(d.value))
      else onCommit?.(d.which === 'top' ? 'topMargin' : 'bottomMargin', Math.round(d.value * 100))
    }
    placeRef.current()
  }

  const reset = (field) => (e) => {
    e.preventDefault(); e.stopPropagation()
    if (field !== 'rightMargin') onVerticalStart?.()
    onCommit?.(field, null)
  }

  const handleProps = (which, field, label) => ({
    role: 'slider',
    tabIndex: -1,
    'aria-label': label,
    title: `${label}: drag to set, double-click for Auto`,
    onPointerDown: begin(which),
    onPointerMove: move,
    onPointerUp: end,
    onPointerCancel: end,
    onDoubleClick: reset(field),
  })

  return (
    <div ref={layerRef} className={styles.marginLayer} data-off="" data-testid="chart-margin-handles">
      {/* hidden by CSS until `data-show` (⛔ never an inline display:none: tests read that as ChartToolbar's hiddenHost) */}
      <div ref={guideRef} className={styles.marginGuide} />
      <div ref={topRef} className={`${styles.marginHandle} ${styles.marginHandleY}`} data-which="top"
        {...handleProps('top', 'topMargin', 'Top margin')}>
        <span className={styles.marginArrowLeft} />
      </div>
      <div ref={botRef} className={`${styles.marginHandle} ${styles.marginHandleY}`} data-which="bottom"
        {...handleProps('bottom', 'bottomMargin', 'Bottom margin')}>
        <span className={styles.marginArrowLeft} />
      </div>
      <div ref={gapRef} className={`${styles.marginHandle} ${styles.marginHandleX}`} data-which="gap"
        {...handleProps('gap', 'rightMargin', 'Right margin')}>
        <span className={styles.marginArrowUp} />
        <span ref={gapLabelRef} className={styles.marginGapLabel} />
      </div>
    </div>
  )
}
