// app/src/pages/positioning/CompositeChart.jsx — the sentiment composite (0 fear … 100 greed,
// weekly) with the S&P 500 (SPY) on a right-hand axis, the fear and greed zones shaded.
// Chart.js through react-chartjs-2, like SeriesPanel. It fills its box (the card flexes).
import { useMemo } from 'react'
import {
  Chart as ChartJS,
  CategoryScale, LinearScale,
  LineController, LineElement, PointElement,
  Tooltip, Filler,
} from 'chart.js'
import { Chart } from 'react-chartjs-2'
import { withAlpha } from '../../lib/theme'
import { fmtAxis, fmtDay, PRICE_LINE, GRID, AXIS_TEXT, SERIES, SIG_LENS_PALETTE } from '../breadth/signature/sigFormat'
import { alignAsOf } from './positioningFormat'
import { FEAR_LINE, GREED_LINE, yearsBefore } from './positioningComposite'
import styles from './Positioning.module.css'

ChartJS.register(CategoryScale, LinearScale, LineController, LineElement, PointElement, Tooltip, Filler)

export const COMPOSITE_COLOR = SERIES[0]
const FEAR_FILL = withAlpha(SIG_LENS_PALETTE.bear, 0.09)
const GREED_FILL = withAlpha(SIG_LENS_PALETTE.bull, 0.09)

const YEARS = { '1y': 1, '3y': 3, '5y': 5, max: null }

/** Shades 0..FEAR_LINE and GREED_LINE..100 under the lines, with a quiet word in each. */
const zonesPlugin = {
  id: 'positioningZones',
  beforeDatasetsDraw(chart) {
    const { ctx, chartArea: a, scales: { y } } = chart
    if (!a || !y) return
    ctx.save()
    const band = (from, to, fill, word) => {
      const top = y.getPixelForValue(to)
      const bottom = y.getPixelForValue(from)
      ctx.fillStyle = fill
      ctx.fillRect(a.left, top, a.right - a.left, bottom - top)
      ctx.fillStyle = AXIS_TEXT
      ctx.font = '500 11px sans-serif'
      ctx.textBaseline = from === 0 ? 'bottom' : 'top'
      ctx.fillText(word, a.left + 8, from === 0 ? bottom - 5 : top + 5)
    }
    band(GREED_LINE, 100, GREED_FILL, 'Greed zone')
    band(0, FEAR_LINE, FEAR_FILL, 'Fear zone')
    ctx.restore()
  },
}

function spanDays(labels) {
  if (labels.length < 2) return 365
  return Math.round((Date.parse(labels[labels.length - 1]) - Date.parse(labels[0])) / 86400000)
}

export default function CompositeChart({ dates, values, bars, range = '3y' }) {
  const view = useMemo(() => {
    if (!dates?.length) return null
    const yrs = YEARS[range]
    const floor = yrs == null ? '' : yearsBefore(dates[dates.length - 1], yrs)
    const i0 = Math.max(0, dates.findIndex(d => d > floor))
    const labels = dates.slice(i0)
    const comp = values.slice(i0).map(v => (v == null ? null : Math.round(v * 10) / 10))
    const price = bars?.length ? alignAsOf(labels, bars) : null
    return { labels, comp, price: price && price.some(v => v != null) ? price : null }
  }, [dates, values, bars, range])

  if (!view) return <div className={styles.empty}>Not enough history yet.</div>
  const span = spanDays(view.labels)

  const data = {
    labels: view.labels,
    datasets: [
      {
        type: 'line', label: 'Composite', data: view.comp, yAxisID: 'y',
        borderColor: COMPOSITE_COLOR, borderWidth: 1.8, tension: 0.25,
        pointRadius: 0, pointHoverRadius: 3, spanGaps: true,
      },
      ...(view.price ? [{
        type: 'line', label: 'S&P 500 (SPY)', data: view.price, yAxisID: 'y1',
        borderColor: PRICE_LINE, borderWidth: 1.2, tension: 0.2,
        pointRadius: 0, pointHoverRadius: 3, spanGaps: true,
      }] : []),
    ],
  }
  const opts = {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    interaction: { mode: 'index', intersect: false },
    plugins: {
      legend: { display: false },
      tooltip: {
        callbacks: {
          title: items => (items?.[0] ? fmtDay(items[0].label) : ''),
          label: item => (item.raw == null ? '' : item.dataset.yAxisID === 'y'
            ? ` Composite ${Math.round(item.raw)}`
            : ` S&P 500 (SPY) ${Number(item.raw).toFixed(2)}`),
        },
      },
    },
    scales: {
      x: {
        grid: { display: false },
        border: { display: false },
        ticks: {
          color: AXIS_TEXT, maxTicksLimit: 8, maxRotation: 0, autoSkip: true, font: { size: 11 },
          callback(v) { return fmtAxis(this.getLabelForValue(v), span) },
        },
      },
      y: {
        min: 0, max: 100,
        afterFit: axis => { axis.width = 40 },
        grid: { color: ctx => (ctx.tick.value === 50 ? withAlpha(AXIS_TEXT, 0.45) : GRID) },
        border: { display: false },
        ticks: { color: AXIS_TEXT, stepSize: 25, font: { size: 11 } },
      },
      y1: {
        display: !!view.price,
        position: 'right',
        afterFit: axis => { axis.width = 52 },
        grid: { display: false },
        border: { display: false },
        ticks: { color: AXIS_TEXT, maxTicksLimit: 5, font: { size: 11 }, callback: v => String(Math.round(v)) },
      },
    },
  }
  return <Chart type="line" data={data} options={opts} plugins={[zonesPlugin]} />
}
