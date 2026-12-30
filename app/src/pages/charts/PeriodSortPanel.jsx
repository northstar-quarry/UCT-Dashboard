// Custom-Period Sort's results window: the Period Sort widget (PeriodSortWidget, the same one the board docks) floating
// over the canvas, linked to the chart the period was picked on. It can dock into the grid or become a tab.
import { useMemo } from 'react'
import FloatingListWindow from './FloatingListWindow'
import { useChartLink } from './chartLink'

const HEIGHT = 560
const STOCK_W = 528   // Symbol · % Change · Industry with no filler
const GROUP_W = 450   // the wide group-name column · % Change · Stocks

/** `chartId`: the chart it was opened on (chartLink.js). `startColor`: the group to link to when there is none. */
export default function PeriodSortPanel({ start, end, onClose, onDock, onAddAsTab, tabTargets = [], group = null, symbolsFilter = null, titlePrefix = null, offset = 0, startColor = 'A', chartId = null }) {
  const chart = useChartLink(chartId)
  const fallback = useMemo(() => ({ group: startColor }), [startColor])
  const opts = useMemo(() => ({ start, end, group, symbolsFilter, titlePrefix }), [start, end, group, symbolsFilter, titlePrefix])
  return (
    <FloatingListWindow
      type="periodsort"
      opts={opts}
      link={chart || fallback}
      width={group ? GROUP_W : STOCK_W}
      height={HEIGHT}
      offset={offset}
      onClose={onClose}
      onDock={onDock}
      floatTabTargets={tabTargets}
      onFloatToTab={onAddAsTab}
    />
  )
}
