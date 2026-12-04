// app/src/pages/charts/useChartFirstFrame.js
//
// ⭐ (2026-11-29, the cold first open of /charts) THE CHART COMMITS FIRST; THE REST OF THE BOARD IN THE NEXT FRAME.
// Measured (rig A/B 46293254195, source-mapped): the board's mount was ONE task of ~410-490 ms, every widget's render,
// commit and mount requests together, and the chart's first frame waited for all of it. The board's first batch of
// widgets still mounts together up to the cap (#3181, useStaggeredMount); until the page's first chart has painted
// (lib/firstChartPaint.js) plus one animation frame, a NON-chart widget renders its existing queued placeholder: the
// header and chrome as always and the body's neutral "Loading…", so react-grid-layout's geometry, the layout the member
// sees and the chart pane's rect never move (#3181's intent: no reflow, no staggered pop-in of the chart), and none of
// that widget's own mount requests leave before the chart is drawn.
//   * Open at once where the board holds widgets and no chart, or once the page's first chart has painted (any later
//     visit of the page).
//   * Never more than CHART_FIRST_MAX_WAIT_MS behind: a chart that cannot paint (an error, a dead symbol) holds nothing.
//   * Latched: once open it stays open for the board's life.
import { useEffect, useRef, useState } from 'react'
import { firstChartPaintedYet, whenFirstChartPainted } from '../../lib/firstChartPaint'

export const CHART_FIRST_MAX_WAIT_MS = 1500

/** `types`: the active widget type of each widget on the main board. True when its non-chart widgets may mount. */
export default function useChartFirstFrame(types, { raf = (fn) => requestAnimationFrame(fn), caf = (h) => cancelAnimationFrame(h) } = {}) {
  const [opened, setOpened] = useState(() => firstChartPaintedYet())
  const latched = useRef(false)
  const hasWidgets = types.length > 0
  const hasChart = types.includes('chart')
  if (opened || (hasWidgets && !hasChart)) latched.current = true
  const open = latched.current
  useEffect(() => {
    if (open || !hasChart) return undefined
    let h = null
    const cancel = whenFirstChartPainted(() => { h = raf(() => setOpened(true)) }, { maxWaitMs: CHART_FIRST_MAX_WAIT_MS })
    return () => { cancel(); if (h != null) caf(h) }
  }, [open, hasChart])   // eslint-disable-line react-hooks/exhaustive-deps
  return open
}

// ⭐⭐ (2026-11-29, review of #3301: measured, the rest of the board's ONE commit after the chart frame was itself a long task,
// its requests 300-700 ms after the chart paint, and a member's first press would have waited behind it) THE REST OF THE
// BOARD MOUNTS ONE WIDGET PER TASK. Once the gate opens, the board's non-chart widgets are admitted in board order, ONE
// per task (`postTask` at 'user-visible' where the browser has it, else a MessageChannel message: a real task boundary,
// so pending input and frames run between two widgets). When the last one is
// admitted the page records `uct:board-complete` after its next frame (the rig reads it). Latched: once every widget of
// the first board is in, any widget added later mounts at once.
export const BOARD_COMPLETE_MARK = 'uct:board-complete'

function defaultPost(fn) {
  try {
    const s = globalThis.scheduler
    if (s && typeof s.postTask === 'function') {
      const ac = new AbortController()
      s.postTask(fn, { priority: 'user-visible', signal: ac.signal }).catch(() => {})
      return () => ac.abort()
    }
  } catch { /* fall through */ }
  if (typeof MessageChannel === 'function') {
    const ch = new MessageChannel()
    let live = true
    ch.port1.onmessage = () => { if (live) fn() }
    ch.port2.postMessage(0)
    return () => { live = false; ch.port1.onmessage = null }
  }
  const t = setTimeout(fn, 0)
  return () => clearTimeout(t)
}

/** `ids`: the board's non-chart widget ids in board order; `open`: the gate. The ids that may mount now. */
export function useStagedRest(ids, open, { post = defaultPost, raf = (fn) => requestAnimationFrame(fn), mark = (n) => { try { performance.mark(n) } catch { /* no marks */ } } } = {}) {
  const [n, setN] = useState(0)
  const done = useRef(false)
  const marked = useRef(false)
  if (open && ids.length > 0 && n >= ids.length) done.current = true
  useEffect(() => {
    if (!open || done.current || n >= ids.length) return undefined
    return post(() => setN((x) => x + 1))
  }, [open, n, ids.length])   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!done.current || marked.current) return
    marked.current = true
    raf(() => mark(BOARD_COMPLETE_MARK))
  })
  return done.current ? ALL : new Set(ids.slice(0, n))
}
const ALL = { has: () => true }
