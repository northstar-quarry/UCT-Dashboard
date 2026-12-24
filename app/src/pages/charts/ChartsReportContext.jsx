// What the Charts board shows that its URL does not, for a report (Help, Release 2 spec E3): the board's name, and
// the symbol, timeframe and indicators of the chart the member is on (the last one hovered or focused, the same chart
// the keyboard shortcuts act on; else the first). Renders nothing.
//
// Nothing is read until the report panel opens: components/feedbackDoor.js calls the getter once, then. So this costs
// the board no render, no listener and no copy of its state.
// ⛔ Generated names only ("EMA 9", "Volume"): the chart's own moving averages and volume, the ones turned on. A
//    formula a member wrote has a name of their own, and it stays here.
import { useContext, useEffect, useRef } from 'react'
import { provideReportContext } from '../../components/feedbackDoor'
import { listIndicators, readEnabled } from '../../components/chart/indicatorRegistry'
import { WorkspaceContext } from './WorkspaceContext'
import { compareChartApi } from './compareGroups'

/** What one chart says about itself: { symbol?, timeframe?, indicators? }. {} when no chart can be read. */
function chartReportContext(chartApiById, activeChartRef) {
  let read = null
  try {
    const api = compareChartApi(chartApiById?.current, activeChartRef?.current)
    // a board chart answers getCaptureState (symbol, tf, the merged settings); a grid cell answers agent.read
    read = api?.getCaptureState?.() || api?.agent?.read?.() || null
  } catch { read = null }
  if (!read) return {}
  const out = {}
  if (typeof read.symbol === 'string' && read.symbol) out.symbol = read.symbol
  if (typeof read.tf === 'string' && read.tf) out.timeframe = read.tf
  const settings = read.settings || read.cs || null
  if (settings) {
    try {
      const names = listIndicators(settings).filter(readEnabled).map((row) => row.label).filter(Boolean)
      if (names.length) out.indicators = names
    } catch { /* the report goes without them */ }
  }
  return out
}

export default function ChartsReportContext({ active = true, board = '' }) {
  const ws = useContext(WorkspaceContext)
  const live = useRef({ board, ws })
  useEffect(() => { live.current = { board, ws } })
  useEffect(() => {
    if (!active) return undefined
    return provideReportContext(() => {
      const now = live.current
      const out = chartReportContext(now.ws?.chartApiById, now.ws?.activeChartRef)
      if (now.board) out.board = now.board
      return out
    })
  }, [active])
  return null
}
