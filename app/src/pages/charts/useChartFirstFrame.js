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
