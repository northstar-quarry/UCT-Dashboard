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
// ⛔ NO LAYOUT READ IN THE FRAME CHAIN, AND NO WORK FOR A CHART NOBODY POINTS AT (2026-12-02, cloud scoreboard
// 46816861929: `getBoundingClientRect <- tick` was 12.2 s of self time inside 80 arrow presses, 27 s of forced style
// and layout). `place()` ran two `getBoundingClientRect` in a frame on every range change, size change and pointer
// move of every chart, the hidden double-buffer layers included: a symbol flip retargets the hidden chart, its range
// changes, and the read forced the whole flip's style and layout inside the frame. Now:
//   - the wrapper/container offsets are MEASURED (`measure()`, the one DOM read) only when a size changes (a
//     ResizeObserver, whose callback runs after layout) and at a drag's start; `place()` uses the cached box plus
//     the library's own numbers;
//   - the handles are visible only while the chart is hovered or a handle is held (StockChart.module.css
//     `.wrapper:hover .marginHandle`), so nothing is scheduled unless the pointer is over this chart or a drag is
//     active, and never inside a hidden layer; the first `place()` after the pointer arrives catches up. A touch
//     screen has no hover to wait for: there every SHOWN chart is followed, from the cached box;
//   - a `place()` whose inputs did not change writes nothing.
// Railed: ChartMarginHandles.noLayoutRead.test.jsx.
//
// ⭐ THE HANDLES SHOW WHAT THE CHART IS DOING, NOT WHAT IS SAVED. The vertical handles sit at the price scale's
// LIVE `scaleMargins` (so after a plain axis drag they still mark the candles' real band) and the right handle at
// the time scale's live `scrollPosition()`. Grabbing one therefore starts from the picture on screen.

import { useEffect, useLayoutEffect, useRef } from 'react'
import { marginFromPointer, gapFromPointer } from './chartMarginGeometry'
// ⛔ The chart's ONE frame chain: a hover may keep at most one animation frame request pending per page
// (StockChart.hoverFrames.test.jsx, the wheel's late arrival). Never a private requestAnimationFrame here.
import { sharedRaf, sharedCaf } from './adaptiveFrameLoop'
import { HIDDEN_LAYER_SELECTOR } from './boardLayer'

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
  const boxRef = useRef(null)       // { ox, oy, h, left, top }: the container in the wrapper, and the wrapper on the page
  const overRef = useRef(false)     // the pointer is over this chart
  const touchRef = useRef(false)    // a screen with no hover, or a finger / pen has touched this chart
  const scrollRef = useRef(null)    // the page-scroll listener a held handle keeps
  const placedRef = useRef('')      // what the last place() wrote (its inputs, joined)
  const saved = useRef({ topPct, bottomPct, gapBars })
  useLayoutEffect(() => { saved.current = { topPct, bottomPct, gapBars } })

  // ⛔ THE ONE DOM READ. Called from the ResizeObserver (after layout, so it forces nothing), at a drag's start, and
  // once by a place() that has no box yet. Never from a chart event or a pointer move.
  const measure = () => {
    const el = containerRef.current, layer = layerRef.current
    if (!el || !layer) return null
    try {
      const host = layer.offsetParent || layer.parentElement
      const hr = host.getBoundingClientRect(), cr = el.getBoundingClientRect()
      boxRef.current = { ox: cr.left - hr.left, oy: cr.top - hr.top, h: cr.height, left: hr.left, top: hr.top }
    } catch { /* keep the last box */ }
    return boxRef.current
  }

  // Geometry of the candles' pane and the plot, in px relative to the layer (= the wrapper).
  const geom = () => {
    const chart = chartRef.current, el = containerRef.current, layer = layerRef.current
    if (!chart || !el || !layer) return null
    try {
      const box = boxRef.current || measure()
      if (!box) return null
      const { ox, oy } = box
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
        paneH = box.h - timeH
      }
      const sm = mainPriceScale()?.options?.()?.scaleMargins || { top: 0.1, bottom: 0.1 }
      const barSpacing = ts.options().barSpacing
      const scrollPos = ts.scrollPosition()
      return { ox, oy, plotW, axisW, timeH, paneTop, paneH, chartH: box.h, sm, barSpacing, scrollPos, ts, left: box.left, top: box.top }
    } catch { return null }
  }

  const place = () => {
    const g = geom()
    const t = topRef.current, b = botRef.current, r = gapRef.current
    if (!t || !b || !r) return
    if (!g || !(g.paneH > 8) || !(g.axisW > 0)) { placedRef.current = ''; layerRef.current?.setAttribute('data-off', ''); return }
    const d = dragRef.current
    const s = saved.current
    // nothing the handles show has moved since the last write (a pointer move over a still chart): write nothing
    const inputs = [g.ox, g.oy, g.chartH, g.plotW, g.axisW, g.timeH, g.paneTop, g.paneH, g.sm.top, g.sm.bottom, g.barSpacing, g.scrollPos,
      d ? d.which : '', d ? d.value : '', s.topPct, s.bottomPct, s.gapBars].join('|')
    if (inputs === placedRef.current) return
    placedRef.current = inputs
    layerRef.current.removeAttribute('data-off')
    const top = d?.which === 'top' ? d.value : g.sm.top
    const bot = d?.which === 'bottom' ? d.value : g.sm.bottom
    const x = g.ox + g.plotW
    t.style.transform = `translate(${x}px, ${g.oy + g.paneTop + top * g.paneH}px)`
    b.style.transform = `translate(${x}px, ${g.oy + g.paneTop + (1 - bot) * g.paneH}px)`
    const gap = d?.which === 'gap' ? d.value : g.scrollPos
    const gx = g.plotW - (Number.isFinite(gap) ? gap : 0) * g.barSpacing - g.barSpacing / 2
    r.style.transform = `translate(${g.ox + clamp(gx, 0, g.plotW)}px, ${g.oy + g.chartH - g.timeH}px)`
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

  // Somebody can see the handles: the pointer is over this chart or a handle is held, and the chart is not in a hidden
  // layer (a flip can hide a chart under a resting pointer before any pointerleave arrives). Reads no layout.
  // `:hover` is the stylesheet's own condition (`.wrapper:hover .marginHandle`): it is true for a pointer that was
  // already over the chart when it mounted. ⛔ A TOUCH SCREEN HAS NO "POINTED AT": `:hover` sticks after a tap, so the
  // handles stay on screen through a flick's glide, a rotation and a resize, and a first touch aimed at a handle must
  // find it there. With no hover (or once a finger or pen has touched this chart) every shown chart is followed.
  const wanted = () => {
    const layer = layerRef.current
    if (!layer) return false
    if (!overRef.current && !dragRef.current && !touchRef.current) {
      let hovered = false
      try { hovered = !!layer.parentElement?.matches?.(':hover') } catch { /* */ }
      if (!hovered) return false
    }
    return !layer.closest(HIDDEN_LAYER_SELECTOR)
  }
  const wantedRef = useRef(wanted)
  const measureRef = useRef(measure)
  useLayoutEffect(() => { wantedRef.current = wanted; measureRef.current = measure })

  // Follow the chart WHILE IT IS POINTED AT: pan / zoom / resize, and any pointer move over it (a plain price-axis drag
  // changes the margins with no chart event). ⛔ NOT `subscribeCrosshairMove`: StockChart's crosshair fan-out has
  // exactly two subscribers (the legend's and the hovered-bar recorder's), and engine/__tests__/legendFromDefinitions
  // pins that count. A range or size change of a chart nobody points at schedules nothing.
  useEffect(() => {
    if (!ready) return undefined
    const chart = chartRef.current
    if (!chart) return undefined
    let raf = 0
    // ...and asked again IN the frame: a flip can hide this chart between the request and the frame
    const frame = () => { raf = 0; if (wantedRef.current()) placeRef.current() }
    const schedule = () => { if (!raf && wantedRef.current()) raf = sharedRaf(frame) }
    let ts
    try { ts = chart.timeScale() } catch { return undefined }
    try { ts.subscribeVisibleLogicalRangeChange(schedule) } catch { /* */ }
    try { ts.subscribeSizeChange(schedule) } catch { /* */ }
    const host = layerRef.current?.parentElement
    try { if (window.matchMedia?.('(hover: none)')?.matches) touchRef.current = true } catch { /* */ }
    const enter = (e) => {
      overRef.current = true
      if (e?.pointerType && e.pointerType !== 'mouse') touchRef.current = true
      schedule()
    }
    const leave = () => { overRef.current = false }
    host?.addEventListener('pointerenter', enter)
    host?.addEventListener('pointermove', enter, { passive: true })
    host?.addEventListener('pointerleave', leave)
    // the box moves only when the wrapper or the container changes size: measured then, after layout
    let ro = null
    if (typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(() => { measureRef.current(); schedule() })
      if (host) ro.observe(host)
      if (containerRef.current) ro.observe(containerRef.current)
    }
    // A pointer already resting on the chart gets no pointerenter and may never move: ask once, in the first frame
    // (the hover state is the page's by then). One frame callback and no read; a chart in a hidden layer asks nothing.
    if (!layerRef.current?.closest?.(HIDDEN_LAYER_SELECTOR)) raf = sharedRaf(frame)
    return () => {
      if (raf) sharedCaf(raf)
      try { ts.unsubscribeVisibleLogicalRangeChange(schedule) } catch { /* */ }
      try { ts.unsubscribeSizeChange(schedule) } catch { /* */ }
      host?.removeEventListener('pointerenter', enter)
      host?.removeEventListener('pointermove', enter)
      host?.removeEventListener('pointerleave', leave)
      ro?.disconnect()
      overRef.current = false
      if (scrollRef.current) { window.removeEventListener('scroll', scrollRef.current, true); scrollRef.current = null }
    }
  }, [ready, chartRef, containerRef])

  // A saved value changed (settings dialog, another tab): re-place once if the handles can be seen; otherwise the
  // next place() sees the new values (they are among its inputs).
  // (Not at mount: the mount's own first frame places, and one chart asks for one frame.)
  const savedSeenRef = useRef(false)
  useEffect(() => {
    if (!ready) { savedSeenRef.current = false; return undefined }
    if (!savedSeenRef.current) { savedSeenRef.current = true; return undefined }
    if (!wantedRef.current()) return undefined
    const id = sharedRaf(() => placeRef.current())
    return () => sharedCaf(id)
  }, [ready, topPct, bottomPct, gapBars])

  const begin = (which) => (e) => {
    if (e.button !== 0) return
    measure()   // a drag starts from where the chart IS: the one read, in the member's own pointerdown
    const g = geom()
    if (!g) return
    e.preventDefault(); e.stopPropagation()
    try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* */ }
    if (which !== 'gap') onVerticalStart?.()
    dragRef.current = { which, value: which === 'top' ? g.sm.top : which === 'bottom' ? g.sm.bottom : g.scrollPos, moved: false }
    layerRef.current?.setAttribute('data-dragging', which)
    // the page scrolling under a held handle moves the wrapper: measured again then (only while a handle is held)
    if (!scrollRef.current) {
      scrollRef.current = () => { measure() }
      window.addEventListener('scroll', scrollRef.current, { capture: true, passive: true })
    }
    placeRef.current()
  }

  const move = (e) => {
    const d = dragRef.current
    if (!d) return
    const g = geom()
    if (!g) return
    e.preventDefault(); e.stopPropagation()
    // the wrapper's page position as the drag's start measured it (no read per pointer move)
    if (d.which === 'gap') {
      const v = gapFromPointer(e.clientX - g.left - g.ox, g.plotW, g.barSpacing)
      if (v == null || v === d.value) return
      d.value = v; d.moved = true
      try { g.ts.scrollToPosition(v, false) } catch { /* */ }
    } else {
      const other = d.which === 'top' ? g.sm.bottom : g.sm.top
      const v = marginFromPointer(d.which, e.clientY - g.top - g.oy - g.paneTop, g.paneH, other)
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
    if (scrollRef.current) { window.removeEventListener('scroll', scrollRef.current, true); scrollRef.current = null }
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
