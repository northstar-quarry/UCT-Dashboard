/**
 * (owner 2026-12-08: "id like the ability to adjust the size of a pane. like make the S&P bigger by dragging pane with
 * mouse") A grab line in the gap between each pair of panes. Dragging it moves the boundary (both panes keep at least
 * MIN_PANE_SHARE); letting go saves the sizes for this pane layout; a double-click goes back to the default sizes.
 *
 * Read from the built option's own grid rects, so a handle sits exactly in the gap the chart drew. The pointer is
 * captured and the event stopped, so a drag here never pans the chart underneath.
 */
import { useRef } from 'react'
import { dragShares, paneGaps } from './panels'
import styles from './BreadthChartsV2.module.css'

export default function PaneHandles({ grid, signature, heightPx, onDrag, onDone, onReset }) {
  const drag = useRef(null)
  const { gaps, shares, usable } = paneGaps(grid)
  if (!gaps.length || !shares || !heightPx) return null
  const at = (e) => {
    const d = drag.current
    if (!d) return null
    const delta = (e.clientY - d.y0) / ((heightPx * usable) / 100)
    return dragShares(d.shares, d.i, delta)
  }
  return gaps.map(({ i, y }) => (
    <div
      key={i}
      role="separator"
      aria-orientation="horizontal"
      aria-label="Drag to resize the panes"
      title="Drag to resize · double-click to reset"
      data-testid={`v2-pane-handle-${i}`}
      className={styles.paneHandle}
      style={{ top: `${y}%` }}
      onPointerDown={(e) => {
        e.stopPropagation()
        e.preventDefault()
        e.currentTarget.setPointerCapture?.(e.pointerId)
        drag.current = { i, y0: e.clientY, shares }
      }}
      onPointerMove={(e) => {
        const next = at(e)
        if (next) onDrag(signature, next)
      }}
      onPointerUp={(e) => {
        const next = at(e)
        drag.current = null
        e.currentTarget.releasePointerCapture?.(e.pointerId)
        if (next) onDone(signature, next)
      }}
      onDoubleClick={(e) => { e.stopPropagation(); onReset(signature) }}
    />
  ))
}
