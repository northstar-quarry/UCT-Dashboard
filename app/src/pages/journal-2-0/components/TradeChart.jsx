import { useState } from 'react'
import { listPressOn } from '../../../components/chart/listPressSwitch'
import { readyChart } from '../../../lib/chartSpeed'
import lazyChunk from '../lib/lazyChunk'

// ── TradeChart — ChartPane for a trade's page and a position's page ──
//
// The SAME chart the /charts workspace renders — identity row, session toggle, market clock, timeframe bar, market-cap/earnings/UCT-rating meta,
// settings gear and drawing tools. Lazy, so none of it lands in the eager entry chunk.
//
// ⭐ (2026-12-29, the chart-speed sprint) With uct.listPress.trades on ('1'; off until it has been measured), and for a member who comes from the Journal,
// the chart whose code is here is drawn with the page, and one whose code is still on its way takes its stand-in's place the moment it lands
// (chart/pane/ReadyChartPane.jsx: React's lazy holds it 300 ms more). Code that cannot be fetched is said in the chart's box; the page, and a note being
// written on it, stay. Off, or the page opened from a link: lazyChunk, as it was.
//
// ⛔ THAT WRAPPER IS TAKEN WHERE IT IS HERE ALREADY, NEVER IMPORTED. The build keeps it in the ticker popup's file, which the Journal's first load has. An
// import from these two pages would cut that file in two (+650 bytes on the Journal's first load, measured), and one of the popup with it would put
// 50 KB more in front of a trade opened from a link. (TradeChart.files.test.js holds both.)
const LazyChartPane = lazyChunk(() => import('../../../components/chart/pane/ChartPane'))

const BOX = { height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted, #8a8a8a)' }
/** What stands in the chart's box until it is there: the pages' own <Suspense> shows the same. */
export const CHART_LOADING = <div style={BOX}>Loading chart…</div>
/** `asked`: the member has pressed "Try again" here before. ⛔ Chromium remembers a failed `import()` and refuses the same address without a request
 *  (measured: ../lib/lazyChunk.js), and a new address is no way round it: the built file does not export `default`, its loader maps it. So the second time
 *  the way out is the page, by the member's own press. Never offline: that press would leave them with no page at all. */
const chartLost = (again, asked) => {
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false
  const page = !offline && asked
  return (
    <div style={{ ...BOX, flexDirection: 'column', gap: 8, padding: 16, textAlign: 'center' }} role="status">
      <span>{offline ? 'You are offline, so this chart could not load.'
        : page ? 'This chart still could not load. Reloading the page should bring it back. Finish any note you are writing here first.'
          : 'This chart could not load.'}</span>
      <button type="button" className="btn btn-ghost" onClick={page ? () => window.location.reload() : again}>{page ? 'Reload the page' : 'Try again'}</button>
    </div>
  )
}

export default function TradeChart(props) {
  const [Ready] = useState(() => (listPressOn('trades') ? readyChart.Pane : null))   // (once: the wrapper landing later never takes a chart down)
  const [asked, setAsked] = useState(false)
  if (!Ready) return <LazyChartPane {...props} />
  return <Ready {...props} standIn={CHART_LOADING} failed={(again) => chartLost(() => { setAsked(true); again() }, asked)} />
}
