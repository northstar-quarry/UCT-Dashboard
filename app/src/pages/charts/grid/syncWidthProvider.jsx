// app/src/pages/charts/grid/syncWidthProvider.jsx
//
// ⭐ (2026-11-29, zero shifts: speed rig 46308953737, ACT-reopen-m1) THE BOARD'S GRID IS LAID OUT AT ITS REAL WIDTH BEFORE
// ITS FIRST PAINT. react-grid-layout's WidthProvider renders the grid at a default 1280 px and learns the real width from
// resize-observer-polyfill, whose callback runs after a throttle, i.e. after the board has PAINTED at 1280 px: every widget
// then moved and grew (x +99 / w +22, x +49 / w +49, on the cold open and the repeats) as a member watched.
//
// This wrapper is WidthProvider's contract (the composed grid gets `innerRef` and `width`) with the width READ in a layout
// effect, before the browser paints, and followed with the native ResizeObserver (its callbacks run in the same frame's
// rendering steps, before paint). Until a width is read (no layout: jsdom, a detached node) the grid gets WidthProvider's
// own 1280.

import { useLayoutEffect, useRef, useState } from 'react'

export const DEFAULT_GRID_WIDTH = 1280

/** The element's content-box width (WidthProvider's `contentRect.width`), or 0. */
export function contentWidthOf(el) {
  if (!el) return 0
  const w = el.clientWidth || 0
  if (!w) return 0
  let pad = 0
  try {
    const cs = getComputedStyle(el)
    pad = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0)
  } catch { pad = 0 }
  return Math.max(0, w - pad)
}

export default function syncWidthProvider(Composed) {
  function SyncWidth(props) {
    const ref = useRef(null)
    const [width, setWidth] = useState(0)
    useLayoutEffect(() => {
      const el = ref.current
      if (!el) return undefined
      const w0 = contentWidthOf(el)
      if (w0 > 0) setWidth(w0)
      if (typeof ResizeObserver === 'undefined') return undefined
      const ro = new ResizeObserver((entries) => {
        const w = entries[0]?.contentRect?.width
        if (w > 0) setWidth(w)
      })
      ro.observe(el)
      return () => ro.disconnect()
    }, [])
    return <Composed innerRef={ref} {...props} width={width > 0 ? width : DEFAULT_GRID_WIDTH} />
  }
  SyncWidth.displayName = `SyncWidth(${(Composed && (Composed.displayName || Composed.name)) || 'Grid'})`
  return SyncWidth
}
