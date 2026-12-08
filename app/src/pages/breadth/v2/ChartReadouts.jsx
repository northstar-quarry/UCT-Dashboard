/**
 * ⭐ Charts · the readouts around the plot (owner 2026-12-01). Each one SUBSCRIBES to the
 * pointer-speed stores (`chartStore.js`) itself, so a hover or a pan re-renders a row of
 * text — never the tab, never the ECharts option.
 *
 *   ChartLegend    the legend row: swatch · name · value · change. At rest it reads the
 *                  newest session in view and the change across the view; under the
 *                  crosshair it reads that session and the change vs N sessions before.
 *   RangeReadout   "Jan 2, 2008 → Nov 30, 2026  18.9 yrs · 4,762 sessions" (or the hovered day)
 *   StatsRail      the visible window, studied: last, change, low / high, mean, percentile, corr.
 *   MeasureCard    a measured span: every series' move across it.
 *   WindowTable    the data table, for the sessions in view.
 *   LiveRangeTabs  the range tabs, lit only while the view still matches one.
 */
import { useMemo } from 'react'
import { useStore } from './chartStore'
import { RangeTabs } from './ChartsToolbar'
import { formatValue } from './chartOption'
import { rangeReadout, matchRange } from './viewWindow'
import { windowStats, correlation, changeOver, lastAtOrBefore, firstAtOrAfter } from './seriesMath'
import { formatTooltipDate } from '../chartTicks'
import { fmtDay, fmtShort } from '../signature/sigFormat'
import { sig } from '../signature/sigKit'
import styles from './BreadthChartsV2.module.css'

const MINUS = '−'
const isNum = v => typeof v === 'number' && Number.isFinite(v)

/** "+1.25" / "−3.4" — a signed change in the series' own units. */
function signed(v, digits = null) {
  if (!isNum(v)) return '—'
  const abs = Math.abs(v)
  const body = digits !== null ? abs.toFixed(digits) : formatValue(Math.round(abs * 100) / 100)
  return `${v > 0 ? '+' : v < 0 ? MINUS : ''}${body}`
}
const signedPct = v => (isNum(v) ? `${signed(v, Math.abs(v) < 10 ? 2 : 1)}%` : '—')
/** The published window when it belongs to these dates, else the caller's default for them. */
function useViewOr(store, fallback) {
  const v = useStore(store)
  return v && fallback && v.dates === fallback.dates ? v : fallback
}

const tone = v => (!isNum(v) || v === 0 ? sig.flat : v > 0 ? sig.up : sig.down)

/** The legend row. `items`: [{key, label, colour, price}] — price rows read % changes. */
export function ChartLegend({ items, valuesByKey, viewStore, fallback, hoverStore, hoverN = 5, hidden, onToggle, windowDelta = true,
  editing = null, onEditStyle = null, renderEditor = null }) {
  const view = useViewOr(viewStore, fallback)
  const hover = useStore(hoverStore)
  const end = view?.end ?? -1
  const start = view?.start ?? 0
  const at = hover ?? end
  return (
    <div className={styles.legend} data-testid="v2-legend">
      {items.map(item => {
        const values = valuesByKey?.[item.key] ?? []
        const point = hover !== null ? (isNum(values[at]) ? { value: values[at], index: at } : null) : lastAtOrBefore(values, end)
        let delta = null
        let deltaTitle = ''
        if (point) {
          if (hover !== null) {
            const c = changeOver(values, point.index, hoverN)
            delta = c ? (item.price ? c.pct : c.abs) : null
            deltaTitle = `Change vs ${hoverN} session${hoverN === 1 ? '' : 's'} earlier`
          } else if (windowDelta) {
            // (2026-12-02) not on a long range: "S&P +400%" across 18 years said nothing
            const first = firstAtOrAfter(values, start, end)
            if (first && first.index < point.index) {
              delta = item.price
                ? (first.value ? ((point.value - first.value) / Math.abs(first.value)) * 100 : null)
                : point.value - first.value
              deltaTitle = 'Change across the sessions in view'
            }
          }
        }
        const off = hidden.has(item.key)
        const button = (
          <button
            key={item.key}
            type="button"
            aria-pressed={!off}
            aria-label={`${item.label}, ${point ? formatValue(point.value) : 'no value'}${off ? ', hidden' : ''}`}
            title={off ? 'Show this series' : 'Hide this series'}
            className={`${styles.legendItem} ${off ? styles.legendOff : ''}`}
            onClick={() => onToggle(item.key)}
          >
            {!onEditStyle && <span className={styles.swatch} style={{ background: item.colour }} aria-hidden="true" />}
            <span className={styles.legendName}>{item.label}</span>
            <span className={styles.legendValue}>{point ? formatValue(Math.round(point.value * 100) / 100) : '—'}</span>
            {delta !== null && (
              <span className={`${styles.legendDelta} ${tone(delta)}`} title={deltaTitle}>
                {item.price ? signedPct(delta) : signed(delta)}
              </span>
            )}
          </button>
        )
        if (!onEditStyle) return button
        // (owner 2026-12-08) the color dot opens the line's look; the name still hides / shows it
        return (
          <span key={item.key} className={styles.legendSlot}>
            <button type="button" className={styles.swatchBtn} aria-label={`${item.label} line style`}
                    aria-expanded={editing === item.key} title="Color, opacity, line style, area"
                    data-testid={`v2-style-${item.key}`} onClick={() => onEditStyle(editing === item.key ? null : item.key)}>
              <span className={styles.swatch} style={{ background: item.colour }} aria-hidden="true" />
            </button>
            {button}
            {editing === item.key && renderEditor?.(item)}
          </span>
        )
      })}
    </div>
  )
}

/** The visible range (or the hovered session), with the status chips after it. */
export function RangeReadout({ dates, viewStore, fallback, hoverStore, chips = null }) {
  const view = useViewOr(viewStore, fallback)
  const hover = useStore(hoverStore)
  const text = useMemo(() => rangeReadout(dates, view), [dates, view])
  if (!text) return chips ? <div className={styles.readout}>{chips}</div> : null
  return (
    <div className={styles.readout} data-testid="v2-range-readout">
      {hover !== null && dates[hover]
        ? <span className={styles.readoutRange}>{formatTooltipDate(dates[hover])}</span>
        : <>
            <span className={styles.readoutRange}>{text.range}</span>
            <span className={styles.readoutExtent}>{text.extent}</span>
          </>}
      {chips}
    </div>
  )
}

/** The range tabs, lit while the view still IS that range (a drag can leave every tab dark). */
export function LiveRangeTabs({ ranges, rangeId, viewStore, fallback, dates, today, maxFrom, loadedFrom, onChange, onCustom }) {
  const view = useViewOr(viewStore, fallback)
  let value = rangeId
  if (rangeId !== 'custom' && view?.dragged) {
    value = matchRange(view, dates, ranges, { today, maxFrom, loadedFrom }) ?? null
  }
  return <RangeTabs ranges={ranges} value={value} onChange={onChange} custom onCustom={onCustom} />
}

/** The visible window, studied. `items` as the legend; `priceKey` is the correlation basis. */
export function StatsRail({ items, valuesByKey, rawByKey, viewStore, fallback, priceKey, priceLabel, transformLabel }) {
  const view = useViewOr(viewStore, fallback)
  const rows = useMemo(() => {
    if (!view) return []
    return items.map(item => {
      const st = windowStats(valuesByKey?.[item.key] ?? [], view.start, view.end)
      const corr = priceKey && !item.price && rawByKey?.[priceKey]
        ? correlation(rawByKey[item.key] ?? [], rawByKey[priceKey], view.start, view.end)
        : null
      return { ...item, st, corr }
    })
  }, [items, valuesByKey, rawByKey, view, priceKey])
  return (
    <aside className={styles.stats} data-testid="v2-stats" aria-label="Statistics for the sessions in view">
      <div className={styles.statsHead}>
        <span className={sig.cardTitle}>In view</span>
        {transformLabel && <span className={styles.statsNote}>{transformLabel}</span>}
      </div>
      {rows.map(r => (
        <section key={r.key} className={styles.statsBlock}>
          <div className={styles.statsName}>
            <span className={styles.swatch} style={{ background: r.colour }} aria-hidden="true" />
            {r.label}
          </div>
          {!r.st ? <p className={styles.statsEmpty}>No readings in view</p> : (
            <dl className={styles.statsGrid}>
              <dt>Last</dt><dd>{formatValue(round2(r.st.last))}</dd>
              <dt>Change</dt>
              <dd className={tone(r.st.change)}>{r.price ? signedPct(r.st.changePct) : signed(r.st.change)}</dd>
              <dt>Low – high</dt><dd>{formatValue(round2(r.st.min))} – {formatValue(round2(r.st.max))}</dd>
              <dt>Mean</dt><dd>{formatValue(round2(r.st.mean))}</dd>
              <dt title="Where the last reading sits among the readings in view">Percentile</dt><dd>{r.st.pctile}</dd>
              {r.corr !== null && (
                <>
                  <dt title={`Pearson correlation of levels with ${priceLabel}, sessions in view`}>Corr. {priceLabel}</dt>
                  <dd>{signed(r.corr, 2)}</dd>
                </>
              )}
            </dl>
          )}
        </section>
      ))}
    </aside>
  )
}
const round2 = v => (isNum(v) ? Math.round(v * 100) / 100 : v)

/** A measured span: each series' value at both ends and the move between. */
export function MeasureCard({ measure, dates, items, valuesByKey, onClose }) {
  const a = dates.indexOf(measure.from)
  const b = dates.indexOf(measure.to)
  if (a < 0 || b < 0) return null
  const sessions = b - a
  const sameYear = measure.from.slice(0, 4) === measure.to.slice(0, 4)
  return (
    <div className={styles.measure} role="status" data-testid="v2-measure">
      <div className={styles.measureHead}>
        <span className={styles.measureSpan}>
          {sameYear ? fmtShort(measure.from) : fmtDay(measure.from)} → {fmtDay(measure.to)}
        </span>
        <span className={styles.readoutExtent}>{sessions} session{sessions === 1 ? '' : 's'}</span>
        <button type="button" className={sig.iconBtn} aria-label="Clear the measurement" title="Clear (Esc)" onClick={onClose}>×</button>
      </div>
      {items.map(item => {
        const v = valuesByKey?.[item.key] ?? []
        const from = firstAtOrAfter(v, a, b)
        const to = lastAtOrBefore(v, b)
        const ok = from && to && to.index >= from.index
        const d = ok ? to.value - from.value : null
        const dp = ok && from.value ? (d / Math.abs(from.value)) * 100 : null
        return (
          <div key={item.key} className={styles.measureRow}>
            <span className={styles.swatch} style={{ background: item.colour }} aria-hidden="true" />
            <span className={styles.legendName}>{item.label}</span>
            <span className={styles.measureVals}>{ok ? `${formatValue(round2(from.value))} → ${formatValue(round2(to.value))}` : '—'}</span>
            <span className={`${styles.legendDelta} ${tone(d)}`}>{ok ? (item.price ? signedPct(dp) : signed(d)) : ''}</span>
          </div>
        )
      })}
    </div>
  )
}

/** The data table — newest first — for the sessions in view. */
export function WindowTable({ dates, selection, labels, valuesByKey, viewStore, fallback, summary }) {
  const view = useViewOr(viewStore, fallback)
  const start = view?.start ?? 0
  const end = view?.end ?? dates.length - 1
  const idx = []
  for (let i = end; i >= start; i -= 1) idx.push(i)
  return (
    <div className={styles.tableWrap} data-testid="v2-data-table-wrap">
      <table id="v2-data-table" className={styles.table} data-testid="v2-data-table">
        <caption className={styles.caption}>{summary}</caption>
        <thead>
          <tr>
            <th scope="col">Date</th>
            {selection.map(key => <th scope="col" key={key}>{labels[key]}</th>)}
          </tr>
        </thead>
        <tbody>
          {idx.map(i => (
            <tr key={dates[i]}>
              <th scope="row">{dates[i]}</th>
              {selection.map(key => (
                // The table's honest-absence convention: a null reading is an em dash.
                <td key={key}>{formatValue(valuesByKey[key]?.[i])}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
