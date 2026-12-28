import ReadyChartPane from '../../../components/chart/pane/ReadyChartPane'
import { listPressOn } from '../../../components/chart/listPressSwitch'
import lazyChunk from '../lib/lazyChunk'

// ── TradeChart — ChartPane for a trade's page and a position's page ──
//
// The SAME chart the /charts workspace renders — identity row, session toggle, market clock, timeframe bar, market-cap/earnings/UCT-rating meta,
// settings gear and drawing tools. Lazy, so none of it lands in the eager entry chunk.
//
// ⭐ (2026-12-28, the chart-speed sprint) With uct.listPress.trades on ('1'; off until it has been measured) the chart whose code is here is drawn with the
// page, and one whose code is still on its way takes its stand-in's place the moment it lands (chart/pane/ReadyChartPane.jsx: React's lazy holds it
// 300 ms more). Code that cannot be fetched is said in the chart's box; the page, and a note being written on it, stay. Off: lazyChunk, as it was.
const LazyChartPane = lazyChunk(() => import('../../../components/chart/pane/ChartPane'))

const BOX = { height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted, #8a8a8a)' }
/** What stands in the chart's box until it is there: the pages' own <Suspense> shows the same. */
export const CHART_LOADING = <div style={BOX}>Loading chart…</div>
const chartLost = (again) => (
  <div style={{ ...BOX, flexDirection: 'column', gap: 8, padding: 16, textAlign: 'center' }} role="status">
    <span>{typeof navigator !== 'undefined' && navigator.onLine === false
      ? 'You are offline, so this chart could not load.'
      : 'This chart could not load. If it still does not after another try, a newer version of the site may be out: reload the page when it suits you.'}</span>
    <button type="button" className="btn btn-ghost" onClick={again}>Try again</button>
  </div>
)

export default function TradeChart(props) {
  return listPressOn('trades') ? <ReadyChartPane {...props} standIn={CHART_LOADING} failed={chartLost} /> : <LazyChartPane {...props} />
}
