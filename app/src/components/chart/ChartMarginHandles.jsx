// ── CHART MARGIN HANDLES (owner 12-01, TC2000 parity) ─────────────────────────
//
// Three on-chart drag handles that set the member's chart margins and SAVE them as chart settings, so the
// view stays locked where the member put it across every symbol, timeframe and layout switch (owner, verbatim:
// "every time i flip charts or anything it reverts back to where it was"):
//
//   ◀ TOP     on the price axis at the highest candle's edge   → `scaleTime.topMargin`    (% of the price pane)
//   ◀ BOTTOM  on the price axis at the lowest candle's edge    → `scaleTime.bottomMargin` (% of the price pane)
//   ▲ RIGHT   on the bottom edge of the CANDLES' pane, under the newest candle → `scaleTime.rightMargin` (bars)
//
// Drag = live preview, release = save. Double-click a handle = back to Auto for that margin. Right-click (a touch
// long-press) = `onHandleMenu(which, x, y, doc)`: the host opens the arrow-color picker in the chart's own document.
//
// ⭐ ALWAYS ON SCREEN, IN AN INK FITTED TO THE CANVAS (owner 12-02: they were hard to see; "we should have it be standard
// easier to see and fit whatever color the user has as their canvas settings"; the gap arrow "always in the price
// pane"). Each arrow's ink is the canvas AT ITS OWN HEIGHT pushed to WCAG 4.5:1 (marginArrowInk.js), or the member's
// `scaleTime.handleColor`; a halo in the local canvas color keeps it apart from candles and grid. Set = filled arrow,
// Auto = outline. The inks are written as per-handle CSS vars (`--m-ink`, `--m-halo`), only when they change.
//
// ⭐ POSITIONS ARE WRITTEN TO THE DOM, NEVER THROUGH REACT STATE. They follow every pan, zoom and crosshair move,
// and the chart's switch budget is 40 ms: a React render per mouse move on a 23k-line host is exactly the cost
// that budget exists to keep out. One rAF-throttled `place()` reads the chart and moves three elements.
//
// ⛔ NO LAYOUT READ IN ANY FRAME (2026-12-02, cloud scoreboard 46816861929: `getBoundingClientRect <- tick` was 12.2 s of
// self time inside 80 arrow presses, 27 s of forced style and layout). Always-on means EVERY chart is followed, the
// hidden double-buffer layer included (so a revealed chart is already right, with no reveal signal to wait for), and
// that is affordable only because `place()` reads no layout:
//   - the wrapper/container offsets are MEASURED (`measure()`, the one DOM read) only by a ResizeObserver (whose callback
//     runs after layout, and which reports every observed element once when observing starts) and at a drag's start;
//     the observer is the chart's OWN window's (a popped-out chart lives in another realm: PoppedLayout.jsx), and a
//     one-shot timer measures if no callback has come by then (never inside a frame); until a box exists nothing is
//     placed and no frame is asked for;
//   - `place()` uses the cached box plus the library's own numbers;
//   - a `place()` whose inputs did not change writes nothing.
// Railed: ChartMarginHandles.noLayoutRead.test.jsx.
//
// ⭐ THE HANDLES SHOW WHAT THE CHART IS DOING, NOT WHAT IS SAVED. The vertical handles sit at the price scale's
// LIVE `scaleMargins` (so after a plain axis drag they still mark the candles' real band) and the right handle at
// the time scale's live `scrollPosition()`. Grabbing one therefore starts from the picture on screen.

import { useEffect, useLayoutEffect, useRef } from 'react'
import { marginFromPointer, gapFromPointer } from './chartMarginGeometry'
import { marginInkFor, canvasAt } from './marginArrowInk'
// ⛔ The chart's ONE frame chain: a hover may keep at most one animation frame request pending per page
// (StockChart.hoverFrames.test.jsx, the wheel's late arrival). Never a private requestAnimationFrame here.
import { sharedRaf, sharedCaf } from './adaptiveFrameLoop'

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))
/** The gap handle's box height (StockChart.module.css `.marginHandleX`): its box ENDS on the candles' pane bottom. */
// Owner 12-02: no bar count under the gap arrow (it is still dragged, Auto on double-click). The arrow keeps the spot it
// had when the 9 px count sat under its 11 px row, so nothing on the chart moves.
const GAP_BOX_H = 20
const LONG_PRESS_MS = 450
const LONG_PRESS_SLOP = 10
/** No observer callback by then (a realm whose observer never reports): measure once, outside any frame. */
const MEASURE_FALLBACK_MS = 250

export default function ChartMarginHandles({
  styles, chartRef, containerRef, candleSeriesRef, mainPriceScale, ready,
  topPct, bottomPct, gapBars, onVerticalStart, onCommit,
  canvasTop = null, canvasBottom = null, handleColor = null, onHandleMenu = null, showGap = true, registerDoor = null,
}) {
  const layerRef = useRef(null)
  const topRef = useRef(null)
  const botRef = useRef(null)
  const gapRef = useRef(null)
  const guideRef = useRef(null)
  const dragRef = useRef(null)      // { which, ... } while a handle is held
  const placeRef = useRef(() => {})
  const boxRef = useRef(null)       // { ox, oy, h, left, top }: the container in the wrapper, and the wrapper on the page
  const scrollRef = useRef(null)    // the page-scroll listener a held handle keeps
  const placedRef = useRef('')      // what the last place() wrote (its inputs, joined)
  const inkRef = useRef({})         // the last ink written per handle
  const pressRef = useRef(null)     // a touch long-press in progress: { timer, x, y }
  const scheduleRef = useRef(null)  // the follow effect's one frame request (every reason to re-place shares it)
  const saved = useRef({ topPct, bottomPct, gapBars, canvasTop, canvasBottom, handleColor })
  useLayoutEffect(() => { saved.current = { topPct, bottomPct, gapBars, canvasTop, canvasBottom, handleColor } })
  const menuRef = useRef(onHandleMenu)
  useLayoutEffect(() => { menuRef.current = onHandleMenu })
  // The picker's VISIBLE touch door (Lane Y7): the chart menu's "Margin arrow color…" item calls the registered door,
  // which opens the SAME picker the arrow's hold opens, through the same menuRef call, anchored under that arrow.
  useLayoutEffect(() => {
    if (!registerDoor) return undefined
    registerDoor((which = 'top') => {
      const el = which === 'bottom' ? botRef.current : which === 'gap' ? gapRef.current : topRef.current
      if (!el) return false
      const r = el.getBoundingClientRect()
      menuRef.current?.(which, r.left, r.bottom + 4, el.ownerDocument)
      return true
    })
    return () => registerDoor(null)
  }, [registerDoor])

  // ⛔ THE ONE DOM READ. Called from the ResizeObserver (after layout, so it forces nothing) and at a drag's start.
  // Never from a frame, a chart event or a pointer move.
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

  // Geometry of the candles' pane and the plot, in px relative to the layer (= the wrapper). Reads no layout.
  const geom = () => {
    const chart = chartRef.current, el = containerRef.current, layer = layerRef.current
    const box = boxRef.current
    if (!chart || !el || !layer || !box) return null
    try {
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

  // The ink of a handle whose CENTER is `y` px down the chart container; written only when it changed.
  const paintInk = (el, which, y, chartH, s) => {
    const t = chartH > 0 ? y / chartH : 0
    const top = s.canvasTop || '#0e0f0d'
    const { ink, halo } = marginInkFor(canvasAt(top, s.canvasBottom || top, t), s.handleColor)
    const last = inkRef.current[which]
    if (last && last.ink === ink && last.halo === halo) return
    inkRef.current[which] = { ink, halo }
    el.style.setProperty('--m-ink', ink)
    el.style.setProperty('--m-halo', halo)
    el.dataset.ink = ink
  }

  const place = () => {
    const g = geom()
    const t = topRef.current, b = botRef.current, r = gapRef.current
    if (!t || !b) return
    if (!g || !(g.paneH > 8) || !(g.axisW > 0)) { placedRef.current = ''; layerRef.current?.setAttribute('data-off', ''); return }
    const d = dragRef.current
    const s = saved.current
    // nothing the handles show has moved since the last write (a pointer move over a still chart): write nothing
    const inputs = [g.ox, g.oy, g.chartH, g.plotW, g.axisW, g.timeH, g.paneTop, g.paneH, g.sm.top, g.sm.bottom, g.barSpacing, g.scrollPos,
      d ? d.which : '', d ? d.value : '', s.topPct, s.bottomPct, s.gapBars, s.canvasTop, s.canvasBottom, s.handleColor].join('|')
    if (inputs === placedRef.current) return
    placedRef.current = inputs
    layerRef.current.removeAttribute('data-off')
    const top = d?.which === 'top' ? d.value : g.sm.top
    const bot = d?.which === 'bottom' ? d.value : g.sm.bottom
    const x = g.ox + g.plotW
    const topY = g.paneTop + top * g.paneH
    const botY = g.paneTop + (1 - bot) * g.paneH
    const gapY = g.paneTop + g.paneH - GAP_BOX_H
    t.style.transform = `translate(${x}px, ${g.oy + topY}px)`
    b.style.transform = `translate(${x}px, ${g.oy + botY}px)`
    const gap = d?.which === 'gap' ? d.value : g.scrollPos
    const gx = g.plotW - (Number.isFinite(gap) ? gap : 0) * g.barSpacing - g.barSpacing / 2
    if (r) r.style.transform = `translate(${g.ox + clamp(gx, 0, g.plotW)}px, ${g.oy + gapY}px)`
    paintInk(t, 'top', topY, g.chartH, s)
    paintInk(b, 'bottom', botY, g.chartH, s)
    if (r) paintInk(r, 'gap', gapY + GAP_BOX_H / 2, g.chartH, s)
    t.toggleAttribute('data-set', s.topPct != null)
    b.toggleAttribute('data-set', s.bottomPct != null)
    if (r) r.toggleAttribute('data-set', s.gapBars != null)
    const guide = guideRef.current
    if (guide) {
      if (d && d.which !== 'gap') {
        guide.setAttribute('data-show', '')
        guide.style.width = `${g.plotW}px`; guide.style.height = '0px'
        guide.style.transform = `translate(${g.ox}px, ${g.oy + (d.which === 'top' ? topY : botY)}px)`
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
  const measureRef = useRef(measure)
  useLayoutEffect(() => { measureRef.current = measure })

  // Follow the chart: pan / zoom / resize, and any pointer move over it (a plain price-axis drag changes the margins
  // with no chart event). ⛔ NOT `subscribeCrosshairMove`: StockChart's crosshair fan-out has exactly two subscribers
  // (the legend's and the hovered-bar recorder's), and engine/__tests__/legendFromDefinitions pins that count.
  useEffect(() => {
    if (!ready) return undefined
    const chart = chartRef.current
    if (!chart) return undefined
    let raf = 0
    const frame = () => { raf = 0; placeRef.current() }
    const schedule = () => { if (!raf) raf = sharedRaf(frame) }
    scheduleRef.current = schedule
    let ts
    try { ts = chart.timeScale() } catch { return undefined }
    try { ts.subscribeVisibleLogicalRangeChange(schedule) } catch { /* */ }
    try { ts.subscribeSizeChange(schedule) } catch { /* */ }
    const host = layerRef.current?.parentElement
    host?.addEventListener('pointerenter', schedule)
    host?.addEventListener('pointermove', schedule, { passive: true })
    // the box moves only when the wrapper or the container changes size: measured then, after layout. The observer
    // also reports each element once when observing starts: that is the mount's measurement.
    let ro = null
    const win = host?.ownerDocument?.defaultView || window
    if (typeof win.ResizeObserver === 'function') {
      ro = new win.ResizeObserver(() => { measureRef.current(); schedule() })
      if (host) ro.observe(host)
      if (containerRef.current) ro.observe(containerRef.current)
    }
    const fallback = setTimeout(() => { if (!boxRef.current && measureRef.current()) schedule() }, MEASURE_FALLBACK_MS)
    return () => {
      clearTimeout(fallback)
      if (raf) sharedCaf(raf)
      scheduleRef.current = null
      try { ts.unsubscribeVisibleLogicalRangeChange(schedule) } catch { /* */ }
      try { ts.unsubscribeSizeChange(schedule) } catch { /* */ }
      host?.removeEventListener('pointerenter', schedule)
      host?.removeEventListener('pointermove', schedule)
      ro?.disconnect()
      if (scrollRef.current) { window.removeEventListener('scroll', scrollRef.current, true); scrollRef.current = null }
      if (pressRef.current) { clearTimeout(pressRef.current.timer); pressRef.current = null }
    }
  }, [ready, chartRef, containerRef])

  // A saved value or the canvas changed (settings dialog, another tab, a right-click pick): re-place, in the follow
  // effect's own frame (one request however many reasons). Not at mount: the mount's own first frame places.
  const savedSeenRef = useRef(false)
  useEffect(() => {
    if (!ready) { savedSeenRef.current = false; return }
    if (!savedSeenRef.current) { savedSeenRef.current = true; return }
    scheduleRef.current?.()
  }, [ready, topPct, bottomPct, gapBars, canvasTop, canvasBottom, handleColor])

  // Right-click on an arrow: its own picker, and NOTHING behind it (the chart's native context-menu listener sits on an
  // ancestor and would fire before React's root listener could stop it), so a native listener on each handle.
  useEffect(() => {
    const els = [[topRef.current, 'top'], [botRef.current, 'bottom'], [gapRef.current, 'gap']]
    const offs = els.map(([el, which]) => {
      if (!el) return null
      const fn = (e) => { e.preventDefault(); e.stopPropagation(); menuRef.current?.(which, e.clientX, e.clientY, el.ownerDocument) }
      // touch-menu: the handles' own touch hold (R2) opens the same picker
      el.addEventListener('contextmenu', fn)
      return () => el.removeEventListener('contextmenu', fn)
    })
    return () => offs.forEach((off) => off?.())
  }, [])

  const cancelPress = () => { if (pressRef.current) { clearTimeout(pressRef.current.timer); pressRef.current = null } }

  const end = (e) => {
    cancelPress()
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

  const begin = (which) => (e) => {
    if (e.button !== 0) return
    const box = measure()   // a drag starts from where the chart IS: the one read, in the member's own pointerdown
    if (!box) return
    const g = geom()
    if (!g) return
    e.preventDefault(); e.stopPropagation()
    const target = e.currentTarget, pointerId = e.pointerId
    try { target.setPointerCapture(pointerId) } catch { /* */ }
    if (which !== 'gap') onVerticalStart?.()
    dragRef.current = { which, value: which === 'top' ? g.sm.top : which === 'bottom' ? g.sm.bottom : g.scrollPos, moved: false }
    layerRef.current?.setAttribute('data-dragging', which)
    // the page scrolling under a held handle moves the wrapper: measured again then (only while a handle is held)
    if (!scrollRef.current) {
      scrollRef.current = () => { measure() }
      window.addEventListener('scroll', scrollRef.current, { capture: true, passive: true })
    }
    // a finger held still on an arrow opens its color picker (the touch right-click), and drags nothing
    cancelPress()
    if (e.pointerType && e.pointerType !== 'mouse') {
      const x = e.clientX, y = e.clientY
      pressRef.current = {
        x, y,
        timer: setTimeout(() => {
          pressRef.current = null
          if (dragRef.current?.moved) return
          end({ currentTarget: target, pointerId })
          menuRef.current?.(which, x, y, target.ownerDocument)
        }, LONG_PRESS_MS),
      }
    }
    placeRef.current()
  }

  const move = (e) => {
    // a finger's jitter inside the slop is still a press, not a drag: nothing moves until it leaves the slop
    const p = pressRef.current
    if (p) {
      if (Math.abs(e.clientX - p.x) <= LONG_PRESS_SLOP && Math.abs(e.clientY - p.y) <= LONG_PRESS_SLOP) return
      cancelPress()
    }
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

  const reset = (field) => (e) => {
    e.preventDefault(); e.stopPropagation()
    if (field !== 'rightMargin') onVerticalStart?.()
    onCommit?.(field, null)
  }

  const handleProps = (which, field, label) => ({
    role: 'slider',
    tabIndex: -1,
    'aria-label': label,
    title: `${label}: drag to set, double-click for Auto, right-click for its color`,
    onPointerDown: begin(which),
    onPointerMove: move,
    onPointerUp: end,
    onPointerCancel: end,
    onDoubleClick: reset(field),
  })

  // Outline (Auto) or filled (set): the stylesheet fills `.marginInk` under `[data-set]`. The halo path is drawn first,
  // wider, in the canvas color.
  const arrow = (d) => (
    <svg className={styles.marginArrow} width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
      <path className={styles.marginHalo} d={d} />
      <path className={styles.marginInk} d={d} />
    </svg>
  )

  return (
    <div ref={layerRef} className={styles.marginLayer} data-off="" data-testid="chart-margin-handles">
      {/* hidden by CSS until `data-show` (⛔ never an inline display:none: tests read that as ChartToolbar's hiddenHost) */}
      <div ref={guideRef} className={styles.marginGuide} />
      <div ref={topRef} className={`${styles.marginHandle} ${styles.marginHandleY}`} data-which="top"
        {...handleProps('top', 'topMargin', 'Top margin')}>
        {arrow('M8.5 1.5 L1.5 5 L8.5 8.5 Z')}
      </div>
      <div ref={botRef} className={`${styles.marginHandle} ${styles.marginHandleY}`} data-which="bottom"
        {...handleProps('bottom', 'bottomMargin', 'Bottom margin')}>
        {arrow('M8.5 1.5 L1.5 5 L8.5 8.5 Z')}
      </div>
      {/* (owner 12-03) the Margin arrows style has no bottom arrow: the right gap holds its pixels through a zoom instead */}
      {showGap && (
        <div ref={gapRef} className={`${styles.marginHandle} ${styles.marginHandleX}`} data-which="gap"
          {...handleProps('gap', 'rightMargin', 'Right margin')}>
          {arrow('M1.5 8.5 L5 1.5 L8.5 8.5 Z')}
        </div>
      )}
    </div>
  )
}
