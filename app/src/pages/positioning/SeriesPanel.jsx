// app/src/pages/positioning/SeriesPanel.jsx — one card: an indicator chart with the
// S&P 500 (SPY) underneath on the same date axis. Chart.js through react-chartjs-2,
// the approach CotData.jsx uses. The card flexes to its grid row; the indicator chart
// takes the height left over. Optional: the reading's typical range (its middle 80% over
// the last 3 years of the range) shaded behind a one-line chart; the legend carries each
// line's latest value and, for one-line charts, where it ranks in that window.
import { useMemo } from 'react'
import {
  Chart as ChartJS,
  CategoryScale, LinearScale,
  LineController, LineElement, PointElement,
  Tooltip, Filler,
} from 'chart.js'
import { Chart } from 'react-chartjs-2'
import { withAlpha } from '../../lib/theme'
import { Card, sig } from '../breadth/signature/sigKit'
import { fmtAxis, fmtDay, PRICE_LINE, GRID, AXIS_TEXT } from '../breadth/signature/sigFormat'
import styles from './Positioning.module.css'
import { alignAsOf, unionDates, valuesOn, fmtReadingDate, fmtGaugeRank } from './positioningFormat'
import { typicalBand, trailingPoints, percentileRank, WINDOW_YEARS } from './positioningComposite'

ChartJS.register(CategoryScale, LinearScale, LineController, LineElement, PointElement, Tooltip, Filler)

const BAND_FILL = withAlpha(AXIS_TEXT, 0.13)

function spanDaysOf(labels) {
  if (labels.length < 2) return 365
  const a = Date.parse(`${labels[0]}T00:00:00Z`)
  const b = Date.parse(`${labels[labels.length - 1]}T00:00:00Z`)
  return Number.isFinite(a) && Number.isFinite(b) ? Math.round((b - a) / 86400000) : 365
}

/** A latest value in its own units: the panel's formatter, else 2 decimals under 10, 1 above. */
function fmtSeriesValue(v, fmt) {
  if (v == null || !Number.isFinite(v)) return '—'
  if (fmt) return fmt(v)
  const s = Math.abs(v) < 10 ? Math.abs(v).toFixed(2) : Math.abs(v).toFixed(1)
  return `${v < 0 ? '−' : ''}${s}`
}

const TOOLTIP = { enabled: true, callbacks: { title: items => (items?.[0] ? fmtDay(items[0].label) : '') } }

/** Shades the y band {lo, hi} across the plot, under the lines. */
function bandPlugin(band) {
  return {
    id: 'positioningBand',
    beforeDatasetsDraw(chart) {
      if (!band) return
      const { ctx, chartArea: a, scales: { y } } = chart
      if (!a || !y) return
      const top = Math.max(a.top, y.getPixelForValue(band.hi))
      const bottom = Math.min(a.bottom, y.getPixelForValue(band.lo))
      if (!(bottom > top)) return
      ctx.save()
      ctx.fillStyle = BAND_FILL
      ctx.fillRect(a.left, top, a.right - a.left, bottom - top)
      ctx.restore()
    },
  }
}

function axisOpts({ showX = false, refLine = null, fmt, span } = {}) {
  return {
    x: {
      grid: { display: false },
      border: { display: false },
      ticks: showX ? {
        color: AXIS_TEXT, maxTicksLimit: 6, maxRotation: 0, autoSkip: true, font: { size: 11 },
        callback(v) { return fmtAxis(this.getLabelForValue(v), span) },
      } : { display: false },
    },
    y: {
      afterFit: axis => { axis.width = 52 },
      grid: {
        color: ctx => (refLine != null && ctx.tick.value === refLine ? AXIS_TEXT : GRID),
      },
      border: { display: false },
      ticks: { color: AXIS_TEXT, maxTicksLimit: 5, font: { size: 11 }, ...(fmt ? { callback: fmt } : {}) },
    },
  }
}

/**
 * @param {string}  title
 * @param {string=} hint        one faint line under the title
 * @param {Array<{key, label, color, carryDays?, fill?}>} lines
 * @param {object}  seriesByKey the /api/positioning/series `series` map
 * @param {Array|null} priceBars SPY bars (null while loading)
 * @param {number=} refLine     a y value drawn as a brighter rule (e.g. 0, 1)
 * @param {boolean=} showBand   shade a one-line chart's typical range
 * @param {boolean=} showPrice  draw the SPY strip underneath
 */
export default function SeriesPanel({
  title, hint, lines, seriesByKey, priceBars, refLine = null, fmt, className = '', style,
  showBand = true, showPrice = true,
}) {
  const present = lines.filter(l => seriesByKey?.[l.key]?.points?.length)
  const labels = useMemo(
    () => unionDates(present.map(l => seriesByKey[l.key])),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [seriesByKey, lines],
  )
  const price = useMemo(
    () => (showPrice && priceBars && labels.length ? alignAsOf(labels, priceBars) : null),
    [showPrice, priceBars, labels],
  )
  const hasPrice = !!price && price.some(v => v != null)
  const span = spanDaysOf(labels)
  const single = present.length === 1 ? seriesByKey[present[0].key].points : null
  const band = useMemo(() => (single ? typicalBand(single) : null), [single])
  const rank = useMemo(() => {
    if (!single?.length) return null
    const win = trailingPoints(single, WINDOW_YEARS).map(p => p.v)
    return percentileRank(win, single[single.length - 1].v)
  }, [single])
  const windowYears = Math.min(WINDOW_YEARS, Math.max(1, Math.round(span / 365)))

  if (!present.length) {
    return (
      <Card title={title} aria-label={title} className={className} style={style}>
        {hint && <p className={sig.hint}>{hint}</p>}
        <div className={styles.empty}>No data for this range.</div>
      </Card>
    )
  }

  const last = present
    .map(l => seriesByKey[l.key].last)
    .filter(Boolean)
    .sort()
    .pop()

  const data = {
    labels,
    datasets: present.map(l => ({
      type: 'line',
      label: l.label,
      data: valuesOn(labels, seriesByKey[l.key].points, l.carryDays || 0),
      borderColor: l.color,
      backgroundColor: l.fill || 'transparent',
      fill: !!l.fill,
      borderWidth: 1.5,
      tension: 0.2,
      pointRadius: 0,
      pointHoverRadius: 3,
      spanGaps: true,
    })),
  }
  const opts = {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    interaction: { mode: 'index', intersect: false },
    plugins: { legend: { display: false }, tooltip: TOOLTIP },
    scales: axisOpts({ showX: !hasPrice, refLine, fmt, span }),
  }
  const priceData = hasPrice ? {
    labels,
    datasets: [{
      type: 'line', label: 'SPY', data: price, borderColor: PRICE_LINE, borderWidth: 1.2,
      tension: 0.2, pointRadius: 0, pointHoverRadius: 3, spanGaps: true,
    }],
  } : null
  const priceOpts = {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    interaction: { mode: 'index', intersect: false },
    plugins: { legend: { display: false }, tooltip: TOOLTIP },
    scales: axisOpts({ showX: true, fmt: v => String(Math.round(v)), span }),
  }
  const drawBand = showBand && band

  return (
    <Card
      title={title}
      meta={last ? `Through ${fmtReadingDate(last)}` : undefined}
      aria-label={title}
      className={className}
      style={style}
    >
      {hint && <p className={`${sig.hint} ${styles.panelHint}`}>{hint}</p>}
      <div className={styles.legend}>
        {present.map(l => {
          const pts = seriesByKey[l.key].points
          const v = pts[pts.length - 1]?.v
          return (
            <span key={l.key} className={styles.legendItem}>
              <span className={styles.legendSwatch} style={{ background: l.color }} />
              {l.label}
              <span className={styles.legendVal}>{fmtSeriesValue(v, fmt)}</span>
              {single && rank != null && (
                <span className={styles.legendRank} title={`Where the latest reading ranks among the last ${windowYears} year${windowYears > 1 ? 's' : ''}`}>
                  {fmtGaugeRank({ percentile: rank })} · {windowYears}y
                </span>
              )}
            </span>
          )
        })}
        {drawBand && (
          <span className={`${styles.legendItem} ${styles.legendHint}`} title="The middle 80% of readings over the window">
            <span className={styles.legendBand} />
            Typical range
          </span>
        )}
      </div>
      <div className={styles.chartMain}>
        <Chart type="line" data={data} options={opts} plugins={drawBand ? [bandPlugin(band)] : []} />
      </div>
      {hasPrice && (
        <div className={styles.chartPrice}>
          <span className={styles.priceLabel}>S&amp;P 500 (SPY)</span>
          <Chart type="line" data={priceData} options={priceOpts} />
        </div>
      )}
    </Card>
  )
}
