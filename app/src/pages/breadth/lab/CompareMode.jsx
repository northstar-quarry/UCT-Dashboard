/**
 * Compare — today next to past periods, every measure lined up on day 0.
 *
 * Periods arrive from Find precedents, the regime map or "Most similar to today", or the
 * reader adds a date. Small multiples (S&P rebased to day 0, then any measures) and a
 * side-by-side table of the readings on day 0 and what followed.
 */
import { useMemo, useState } from 'react'
import Input from '../../../components/ui/Input'
import { Card, sig } from '../signature/sigKit'
import { fmtDay } from '../signature/sigFormat'
import { useChartChrome } from '../v2/BreadthChartsV2'
import useLabHistory from './useLabHistory'
import {
  HORIZONS, PRICE_KEY, alignedValues, computeMeasures, fmtMeasure, forwardReturn, lastReading, measureLabel,
  rawKeysFor, MEASURE_BY_ID,
} from './labMath'
import { COMPARE_INKS, multipleOption } from './labCharts'
import { LabChart, MeasureSelect, Signed } from './labUi'
import styles from './Lab.module.css'

const PRE = 40
const POST = 60
const DEFAULT_PANELS = ['pct_above_50sma', 'vix', 'net_hi_lo']
export const MAX_PERIODS = 8

export default function CompareMode({ dates, setDates }) {
  const [panels, setPanels] = useState(DEFAULT_PANELS)
  const ids = useMemo(() => [...new Set(panels)], [panels])
  const hist = useLabHistory(rawKeysFor(ids))
  const m = useMemo(() => computeMeasures(ids, hist.series), [ids, hist.series])
  const price = hist.series?.[PRICE_KEY] ?? null
  const chrome = useChartChrome()

  const at = useMemo(() => new Map(hist.dates.map((d, i) => [d, i])), [hist.dates])
  const snap = d => {
    if (at.has(d)) return d
    return hist.dates.find(x => x >= d) ?? null
  }
  const periods = useMemo(() => dates
    .map(d => ({ date: d, i: at.get(d) }))
    .filter(p => p.i !== undefined), [dates, at])
  const todayIdx = price ? lastReading(price)?.i ?? null : null

  const offsets = useMemo(() => Array.from({ length: PRE + POST + 1 }, (_, j) => j - PRE), [])
  const rowsFor = (values, rebase) => {
    const idxs = periods.map(p => p.i)
    const all = todayIdx == null ? idxs : [...idxs, todayIdx]
    const raw = alignedValues(values, all, PRE, POST)
    const rows = raw.map((r, k) => {
      const base = r[PRE]
      const vals = rebase ? r.map(v => (v == null || base == null || !base ? null : (v / base - 1) * 100)) : r
      const isToday = todayIdx != null && k === raw.length - 1
      return {
        name: isToday ? 'Today' : fmtDay(periods[k].date),
        values: isToday ? vals.map((v, j) => (j <= PRE ? v : null)) : vals,
        ink: COMPARE_INKS[k % COMPARE_INKS.length],
        today: isToday,
        first: k === 0,
      }
    })
    // today last so it draws on top
    return rows
  }

  const [adding, setAdding] = useState('')
  const add = () => {
    const d = snap(adding)
    if (d && !dates.includes(d) && dates.length < MAX_PERIODS) setDates([...dates, d])
    setAdding('')
  }

  if (!dates.length) {
    return (
      <div className={styles.body} data-testid="lab-compare">
        <Card>
          <div className={styles.empty}>
            Pick periods to compare from <b>Find precedents</b> or the <b>Regime map</b>, or add a date here.
            <div className={styles.chips} style={{ justifyContent: 'center', marginTop: 12 }}>
              <Input type="date" className={styles.dateInput} value={adding} min="2008-01-02" aria-label="Add a date"
                onChange={e => setAdding(e.target.value)} data-testid="lab-compare-date" />
              <button type="button" className={styles.addBtn} onClick={add} disabled={!adding || !hist.dates.length}>Add</button>
            </div>
          </div>
        </Card>
      </div>
    )
  }

  return (
    <div className={styles.body} data-testid="lab-compare">
      <div className={styles.chips}>
        <span className={styles.lead}>Today vs {periods.length} period{periods.length === 1 ? '' : 's'}</span>
        <span className={`${styles.chip} ${styles.chipToday}`}><span className={styles.swatch} style={{ background: 'var(--text-bright)' }} />Today</span>
        {periods.map((p, k) => (
          <span key={p.date} className={styles.chip} data-testid={`lab-compare-chip-${p.date}`}>
            <span className={styles.swatch} style={{ background: COMPARE_INKS[k % COMPARE_INKS.length] }} />
            {fmtDay(p.date)}
            <button type="button" className={styles.chipX} aria-label={`Remove ${fmtDay(p.date)}`}
              onClick={() => setDates(dates.filter(d => d !== p.date))}>×</button>
          </span>
        ))}
        {dates.length < MAX_PERIODS && (
          <label className={styles.addDate}>
            + Add a date
            <Input type="date" className={styles.dateInput} value={adding} min="2008-01-02" aria-label="Add a date"
              onChange={e => setAdding(e.target.value)} data-testid="lab-compare-date" />
            {adding && <button type="button" className={styles.addBtn} onClick={add}>Add</button>}
          </label>
        )}
        <span className={styles.chipsEnd}>
          <span className={styles.modeHint}>Day 0 lined up · {PRE} sessions before, {POST} after</span>
          <button type="button" className={sig.linkBtn} onClick={() => setDates([])} data-testid="lab-compare-clear">Clear all</button>
        </span>
      </div>

      {!price && <p className={styles.state}>Reading every session since 2008…</p>}
      {price && (
        <>
          <div className={styles.multiples}>
            <Card title="S&P 500, % from day 0">
              <LabChart height={240} label="S&P 500 paths, lined up on day 0" testId="lab-compare-price"
                option={multipleOption({ offsets, rows: rowsFor(price, true), unit: '%' }, chrome)} />
            </Card>
            {panels.map((id, k) => (
              <Card key={k} title={<MeasureSelect value={id} onChange={v => setPanels(panels.map((x, j) => (j === k ? v : x)))}
                label={`Panel ${k + 2} measure`} testId={`lab-compare-panel-${k}`} />}>
                <LabChart height={240} label={`${measureLabel(id)}, lined up on day 0`}
                  option={multipleOption({ offsets, rows: rowsFor(m[id], false), unit: MEASURE_BY_ID[id]?.unit }, chrome)} />
              </Card>
            ))}
          </div>

          <Card title="Side by side on day 0">
            <div className={styles.tableScroll}>
              <table className={`${sig.table} ${styles.compareTable}`} aria-label="Side by side on day 0" data-testid="lab-compare-table">
                <thead>
                  <tr>
                    <th scope="col">Measure</th>
                    <th scope="col" className={sig.num}>Today</th>
                    {periods.map(p => <th key={p.date} scope="col" className={sig.num}>{fmtDay(p.date)}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {[...new Set(panels)].map(id => (
                    <tr key={id}>
                      <th scope="row">{measureLabel(id)}</th>
                      <td className={sig.num}><b>{fmtMeasure(id, lastReading(m[id])?.v)}</b></td>
                      {periods.map(p => <td key={p.date} className={sig.num}>{fmtMeasure(id, m[id]?.[p.i])}</td>)}
                    </tr>
                  ))}
                  {HORIZONS.filter(h => h.key === 'fwd_20d' || h.key === 'fwd_60d').map(h => (
                    <tr key={h.key}>
                      <th scope="row">S&amp;P next {h.label}</th>
                      <td className={sig.num}><span className={styles.faint}>—</span></td>
                      {periods.map(p => {
                        const v = forwardReturn(price, p.i, h.sessions)
                        return <td key={p.date} className={sig.num}>{v == null ? <span className={styles.faint}>not yet</span> : <Signed v={v} />}</td>
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </>
      )}
    </div>
  )
}
