// app/src/components/chart/PlacedPriceHandles.jsx
//
// ⭐⭐ A PRICE SET ON THE CHART, MOVED BY HAND (2026-12-30). A program's `price` setting (and a pasted Pine script's
// `input.price(…, confirm = true)`) is set by clicking the chart (`pinePick.js`). This is the grip that moves it after that:
// one per placed price, at the plot's right edge on the candles' pane, with the setting's name and price on hover.
//
// Drag it, or focus it and press the arrow keys (one step of the price scale; ten with Shift). ONE write, when it is let go,
// through the caller's checked door (`setInstanceInput`), so a drag is one run of the program and one Undo step. Escape while
// it is held puts it back; Delete takes a program's price off this ticker (`onSet(…, null)`); Ctrl+Z on it takes back the chart's last indicator change (`onUndo`), not its last drawing. While it moves, a guide line and the tag follow it; the program's own drawing follows on release.
//
// ⛔ No React state: the position and the drag live in refs and are written to the elements, so following a pan re-renders
// nothing. The view is followed by `watchChartView` (parked on a hidden board, idle on a still chart).
import { useCallback, useContext, useEffect, useLayoutEffect, useRef } from 'react'
import { BoardVisibilityContext, boardLoopGate } from './boardVisibility'
import { watchChartView } from './chartViewWatcher'
import { pickPriceOf } from './pinePick'
import styles from './PlacedPriceHandles.module.css'

const MOVED_PX = 3        // less than this is a press, not a drag
const KEY_BIG_STEP = 10
const GAP = 4             // from the plot's right edge
const PITCH = 20          // two grips closer than this stand side by side

const stepOf = (series) => {
  try { const m = series.options()?.priceFormat?.minMove; return typeof m === 'number' && m > 0 ? m : 0.01 } catch { return 0.01 }
}
const wordsOf = (series, v) => {
  try { return String(series.priceFormatter().format(v)) } catch { return String(v) }
}

/** `items`: `placedPricesOf(...)`. `onSet(instanceId, key, value)` writes one; a value it refuses leaves the item, and so the grip, where it was. */
export default function PlacedPriceHandles({ chartRef, seriesRef, items, onSet, onUndo = null }) {
  const board = useContext(BoardVisibilityContext)
  const itemsRef = useRef(items)
  const onSetRef = useRef(onSet)
  const layerRef = useRef(null)
  const guideRef = useRef(null)
  const elsRef = useRef(new Map())
  // the one being moved: { id, value, y, from, grab, startY, moved, keys }
  const liveRef = useRef(null)

  const place = useCallback(() => {
    const chart = chartRef?.current
    const series = seriesRef?.current
    const guide = guideRef.current
    if (!guide) return
    if (!chart || !series) return
    let left = 0, width = 0, height = 0
    try {
      width = chart.timeScale().width()
      height = series.getPane().getHeight()
      left = chart.priceScale('left').width() || 0
    } catch { /* no left scale, or a chart going away */ }
    // ⛔ a chart between two draws answers no size and no pixel: the grips stay where they are (each starts hidden). Hiding
    // one for that moment took the keyboard off it after every arrow key
    if (!(width > 0) || !(height > 0)) return
    const live = liveRef.current
    const taken = []
    let guideY = null
    for (const it of itemsRef.current) {
      const el = elsRef.current.get(it.id)
      if (!el) continue
      const mine = live && live.id === it.id ? live : null
      const value = mine ? mine.value : it.value
      let y = null
      if (mine && !mine.keys) y = mine.y
      else { try { y = series.priceToCoordinate(value) } catch { y = null } }
      if (typeof y !== 'number' || !Number.isFinite(y)) continue
      if (y < 0 || y > height) {
        // off the pane: gone, but one that holds the keyboard keeps it
        if (el.ownerDocument.activeElement === el) el.style.opacity = '0'
        else el.style.display = 'none'
        continue
      }
      el.style.opacity = ''
      const col = taken.filter((t) => Math.abs(t - y) < PITCH).length
      taken.push(y)
      el.style.display = 'flex'
      el.style.transform = `translate(${Math.round(left + width - GAP - col * PITCH)}px, ${Math.round(y)}px) translate(-100%, -50%)`
      const text = `${it.label} ${wordsOf(series, value)}`
      const tag = el.lastChild
      if (tag.textContent !== text) tag.textContent = text
      el.setAttribute('aria-valuenow', String(value))
      el.setAttribute('aria-valuetext', wordsOf(series, value))
      if (mine && mine.moved) guideY = y
    }
    guide.style.display = guideY === null ? 'none' : 'block'
    if (guideY !== null) {
      guide.style.width = `${Math.round(width)}px`
      guide.style.transform = `translate(${Math.round(left)}px, ${Math.round(guideY)}px)`
    }
  }, [chartRef, seriesRef])

  useLayoutEffect(() => { itemsRef.current = items; onSetRef.current = onSet; place() })
  useEffect(() => {
    const watcher = watchChartView({
      chartRef, seriesRef, gate: boardLoopGate(board),
      onRange: () => place(),
      extraKey: () => `${chartRef.current.timeScale().width()}`,
      sample: () => { place() },
    })
    return () => watcher.stop()
  }, [chartRef, seriesRef, board, place])

  const letGo = (keep) => {
    const live = liveRef.current
    if (!live) return
    liveRef.current = null
    elsRef.current.get(live.id)?.removeAttribute('data-moving')
    if (keep && live.moved && live.value !== live.from) onSetRef.current(live.instanceId, live.key, live.value)
    place()
  }
  const start = (it, extra) => {
    letGo(true)
    liveRef.current = { id: it.id, instanceId: it.instanceId, key: it.key, value: it.value, from: it.value, moved: false, ...extra }
  }

  const onPointerDown = (it) => (e) => {
    if (e.button) return
    const series = seriesRef.current
    let y = null
    try { y = series.priceToCoordinate(it.value) } catch { y = null }
    if (typeof y !== 'number') return
    e.stopPropagation()
    try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* the pointer is already up */ }
    start(it, { y, grab: y - e.clientY, startY: e.clientY, pointer: e.pointerId })
  }
  const onPointerMove = (e) => {
    const live = liveRef.current
    if (!live || live.keys || live.pointer !== e.pointerId) return
    if (!live.moved && Math.abs(e.clientY - live.startY) < MOVED_PX) return
    const series = seriesRef.current
    let height = 0, raw = null
    try {
      height = series.getPane().getHeight()
      live.y = Math.max(0, Math.min(height, e.clientY + live.grab))
      raw = series.coordinateToPrice(live.y)
    } catch { return }
    const value = pickPriceOf(raw, stepOf(series))
    if (value === null) return
    live.value = value
    live.moved = true
    e.currentTarget.setAttribute('data-moving', '')
    place()
  }
  const onPointerUp = (e) => { if (liveRef.current?.pointer === e.pointerId) letGo(true) }
  const onPointerCancel = (e) => { if (liveRef.current?.pointer === e.pointerId) letGo(false) }

  const onKeyDown = (it) => (e) => {
    if (e.key === 'Escape') {
      if (!liveRef.current) return
      e.preventDefault(); e.stopPropagation()
      letGo(false)
      return
    }
    const letter = (e.ctrlKey || e.metaKey) && !e.altKey ? e.key.toLowerCase() : ''
    if (onUndo && (letter === 'z' || letter === 'y')) {
      e.preventDefault(); e.stopPropagation()
      if (!liveRef.current) onUndo(letter === 'y' || e.shiftKey)
      return
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && it.clears) {
      e.preventDefault(); e.stopPropagation()
      liveRef.current = null
      onSetRef.current(it.instanceId, it.key, null)
      return
    }
    const dir = e.key === 'ArrowUp' ? 1 : e.key === 'ArrowDown' ? -1 : 0
    if (!dir || e.ctrlKey || e.metaKey || e.altKey) return
    // the chart's own arrow keys (the next ticker) are not for a grip that is being moved
    e.preventDefault(); e.stopPropagation()
    const series = seriesRef.current
    if (!series || (liveRef.current && !liveRef.current.keys)) return
    if (liveRef.current?.id !== it.id) start(it, { keys: true })
    const live = liveRef.current
    const step = stepOf(series)
    const value = pickPriceOf(live.value + dir * step * (e.shiftKey ? KEY_BIG_STEP : 1), step)
    if (value === null) return
    live.value = value
    live.moved = true
    e.currentTarget.setAttribute('data-moving', '')
    place()
  }
  const onKeyUp = (e) => { if (liveRef.current?.keys && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) letGo(true) }
  const onBlur = () => { if (liveRef.current?.keys) letGo(true) }

  return (
    <div ref={layerRef} className={styles.layer} data-placed-prices="">
      <div ref={guideRef} className={styles.guide} data-placed-guide="" />
      {items.map((it) => (
        <div key={it.id} role="slider" tabIndex={0} aria-orientation="vertical" className={styles.handle}
          aria-label={`${it.label}, ${it.name}`} aria-valuenow={it.value} data-placed-price={it.key} data-placed-instance={it.instanceId}
          ref={(el) => { if (el) elsRef.current.set(it.id, el); else elsRef.current.delete(it.id) }}
          onPointerDown={onPointerDown(it)} onPointerMove={onPointerMove} onPointerUp={onPointerUp}
          onPointerCancel={onPointerCancel} onLostPointerCapture={onPointerCancel}
          onKeyDown={onKeyDown(it)} onKeyUp={onKeyUp} onBlur={onBlur}>
          <span className={styles.grip} aria-hidden="true" />
          <span className={styles.tag} />
        </div>
      ))}
    </div>
  )
}
