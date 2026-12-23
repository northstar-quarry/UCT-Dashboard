/**
 * The chart inside BarReplay: the member's MAIN chart (ChartPane: its settings, indicators, volume and header) drawing
 * the bars BarReplay hands it, and nothing else (owner go 2026-12-22; before, Replay had a chart of its own with candles
 * only).
 *
 * ⛔ IT WRITES NO BAR. StockChart's single-writer rule covers the developing bar; here the bars arrive whole through
 * `barsOverride`, the door the lab's and Study's replays use: no fetch, no live feed, no shared cache.
 */
import { useMemo } from 'react'
import ChartPane from '../../../../components/chart/pane/ChartPane'

const NO_MARKS = []

export default function ReplayChart({ symbol, tf, bars, visibleBars, extended = null, markers = null, priceLines = null }) {
  const tfCodes = useMemo(() => [tf], [tf])
  const stockChartProps = useMemo(() => ({
    height: '100%',
    barsOverride: bars,
    forceExtendedHours: extended,   // BarReplay steps exactly the bars this draws (its `extended`)
    visibleBarsOverride: visibleBars,
    rightPadBars: 4,
    liveUpdates: false,
    backgroundWarm: false,
    disablePatterns: true,
    hideJournalOverlay: true,     // the caller's own marks are the trade's
    hideCompare: true,
    hideReplay: true,
    hideCountdown: true,
    showRangeSelector: false,
    showDrawingTools: false,
    hotkeysActive: false,
    annotations: NO_MARKS,        // never the member's later drawings on this ticker
    markers,
    priceLines,
  }), [bars, visibleBars, extended, markers, priceLines])
  return (
    <ChartPane sym={symbol} tf={tf} tfCodes={tfCodes} density="full" stored={null} liveFacts={false}
      stockChartProps={stockChartProps} />
  )
}
