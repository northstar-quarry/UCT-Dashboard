/**
 * Regime map — every session since 2008 as a dot on two measures of the reader's choosing,
 * coloured by what the S&P did next, with today and its last 20 sessions drawn on top.
 * Drag a box to select an area: those sessions become a precedent set (what followed, vs any
 * day) that can go straight to Compare.
 *
 * Beside it: "Most similar to today", the analogue engine the Analogues tab used to show
 * (`/api/breadth-monitor/analogues`, 14 measures, z-scored and weighted server-side).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import useSWR from 'swr'
import jsonFetcher from '../../../utils/jsonFetcher'
import { Card, sig } from '../signature/sigKit'
import { MatchesCard, SummaryCard, SWR_OPTS, closestOf } from '../analogues/AnaloguesTab'
import { HORIZONS as ANALOGUE_HORIZONS, analoguesTabKey } from '../analogues/analoguesFormat'
import { useChartChrome } from '../v2/BreadthChartsV2'
import useLabHistory from './useLabHistory'
import {
  HORIZONS, PRICE_KEY, baseRate, computeMeasures, episodes, fmtMeasure, forwardReturn, measureLabel,
  rawKeysFor, returnStats,
} from './labMath'
import { regimeOption } from './labCharts'
import { HorizonPick, LabChart, MeasureSelect, Signed, share } from './labUi'
import styles from './Lab.module.css'

const TRAIL = 20

/** The map fills the window below the bar (440–760 px), and follows a resize. */
function useMapHeight() {
  const calc = () => (typeof window === 'undefined' ? 480 : Math.max(440, Math.min(760, window.innerHeight - 250)))
  const [h, setH] = useState(calc)
  useEffect(() => {
    const on = () => setH(calc())
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [])
  return h
}

export default function RegimeMode({ horizonKey, setHorizonKey, onCompare, live = null }) {
  const [xId, setXId] = useState('pct_above_200sma')
  const [yId, setYId] = useState('sp_vs50')
  const [brushed, setBrushed] = useState(null)     // session indexes inside the box
  const horizon = HORIZONS.find(h => h.key === horizonKey) ?? HORIZONS[2]
  const mapHeight = useMapHeight()
  const ids = useMemo(() => [xId, yId], [xId, yId])
  const hist = useLabHistory(rawKeysFor(ids))
  const m = useMemo(() => computeMeasures(ids, hist.series), [ids, hist.series])
  const price = hist.series?.[PRICE_KEY] ?? null
  const chrome = useChartChrome()

  const view = useMemo(() => {
    const xs = m[xId]
    const ys = m[yId]
    if (!xs || !ys || !price) return null
    const both = i => Number.isFinite(xs[i]) && Number.isFinite(ys[i])
    const points = []
    const at = []
    let last = -1
    for (let i = 0; i < hist.dates.length; i += 1) {
      if (!both(i)) continue
      last = i
      const r = forwardReturn(price, i, horizon.sessions)
      if (r == null) continue
      points.push([xs[i], ys[i], r, hist.dates[i]])
      at.push(i)
    }
    if (last < 0) return null
    const trail = []
    for (let i = Math.max(0, last - TRAIL); i <= last; i += 1) if (both(i)) trail.push([xs[i], ys[i]])
    return { points, at, today: [xs[last], ys[last]], trail, last }
  }, [m, xId, yId, price, hist.dates, horizon.sessions])

  const option = useMemo(() => (view ? regimeOption({
    points: view.points, today: view.today, trail: view.trail,
    xLabel: measureLabel(xId), yLabel: measureLabel(yId),
    fmtX: v => fmtMeasure(xId, v), fmtY: v => fmtMeasure(yId, v), colourLabel: `S&P next ${horizon.label}`,
  }, chrome) : null), [view, xId, yId, chrome, horizon.label])

  // Box select: the chart starts in rectangle-brush mode.
  const chartRef = useRef(null)
  const onReady = useCallback(inst => {
    chartRef.current = inst
    inst.dispatchAction({ type: 'takeGlobalCursor', key: 'brush', brushOption: { brushType: 'rect', brushMode: 'single' } })
  }, [])
  // notMerge redraws drop the cursor: re-arm it with each new option.
  useEffect(() => { if (chartRef.current && option) onReady(chartRef.current) }, [option, onReady])
  const onBrush = useCallback(params => {
    const sel = params?.batch?.[0]?.selected?.find(s => s.seriesIndex === 0)
    const idx = sel?.dataIndex ?? []
    setBrushed(idx.length ? idx : null)
  }, [])
  const clearBrush = () => {
    chartRef.current?.dispatchAction({ type: 'brush', areas: [] })
    setBrushed(null)
  }

  const sel = useMemo(() => {
    if (!brushed || !view || !price) return null
    const sessions = brushed.map(j => view.at[j]).sort((a, b) => a - b)
    const flags = new Array(hist.dates.length).fill(false)
    for (const i of sessions) flags[i] = true
    const eps = episodes(flags, 20)
    return {
      sessions,
      eps,
      days: returnStats(sessions.map(i => forwardReturn(price, i, horizon.sessions))),
      base: baseRate(price, horizon.sessions),
    }
  }, [brushed, view, price, hist.dates.length, horizon.sessions])

  // Most similar to today (the analogue engine).
  const isLive = !!live?.row
  const an = useSWR(analoguesTabKey(isLive), jsonFetcher, SWR_OPTS)
  const closest = closestOf(an.data)
  const aHorizon = ANALOGUE_HORIZONS.find(h => h.key === horizon.key) ?? ANALOGUE_HORIZONS[2]

  return (
    <div className={styles.body} data-testid="lab-regimes">
      <div className={styles.split}>
        <div className={styles.col}>
          <Card>
            <div className={styles.axisPick}>
              <span className={styles.lead} style={{ marginRight: 6 }}>Every session since 2008</span>
              Across <MeasureSelect value={xId} onChange={v => { setXId(v); setBrushed(null) }} label="Across" testId="lab-regime-x" />
              Up <MeasureSelect value={yId} onChange={v => { setYId(v); setBrushed(null) }} label="Up" testId="lab-regime-y" />
              <span style={{ marginLeft: 'auto' }}>Colored by the S&amp;P over the next</span>
              <HorizonPick value={horizon.key} onChange={setHorizonKey} />
            </div>
            {hist.error && <p className={styles.state} role="alert">The history could not be read right now. That is a gap in what we could read, not a market reading.</p>}
            {!option && !hist.error && <p className={styles.state}>Reading every session since 2008…</p>}
            {option && (
              <LabChart height={mapHeight} option={option} testId="lab-regime-map"
                label={`Every session since 2008: ${measureLabel(xId)} against ${measureLabel(yId)}, colored by the S&P over the next ${horizon.label}, today marked`}
                onEvents={{ brushSelected: onBrush }} onChartReady={onReady} />
            )}
            {sel ? (
              <div className={`${styles.mapFoot} ${styles.mapSel}`} data-testid="lab-brush-summary">
                <b data-testid="lab-brush-count">{sel.sessions.length} sessions</b>
                <span className={styles.faint}>{sel.eps.length} episodes</span>
                <span>
                  Next {horizon.label}: <b>{share(sel.days.shareHigher)} higher</b>, median <Signed v={sel.days.median} />
                  <span className={styles.faint}> · any day {share(sel.base.shareHigher)}, <Signed v={sel.base.median} /></span>
                </span>
                <span className={styles.chipsEnd}>
                  <button type="button" className={sig.linkBtn} onClick={clearBrush}>Clear</button>
                  <button type="button" className={`${sig.btn} ${sig.btnPrimary}`} data-testid="lab-brush-compare"
                    onClick={() => onCompare(sel.eps.slice(-6).map(i => hist.dates[i]))}>
                    Compare {Math.min(6, sel.eps.length)} episodes
                  </button>
                </span>
              </div>
            ) : (
              <div className={styles.mapFoot}>
                <span>
                  S&amp;P next {horizon.label}: lower
                  <span className={styles.legendBar} style={{ background: 'linear-gradient(90deg, #e08a3c, #e9c08f, #c9d4e2, #a7c9f7, #5b9cf5)' }} />
                  higher (±10%)
                </span>
                <span>Dashed line: today's last {TRAIL} sessions</span>
                <span style={{ marginLeft: 'auto' }}>Drag a box over any area to study those days</span>
              </div>
            )}
          </Card>
        </div>

        <div className={styles.col}>
          <SummaryCard data={an.data} error={an.error} isLoading={an.isLoading} closest={closest} horizon={aHorizon} title="Most similar to today" />
          {closest.length > 0 && (
            <>
              <MatchesCard closest={closest} horizon={aHorizon} refMetrics={an.data?.reference_metrics ?? {}}
                right={(
                  <button type="button" className={`${sig.btn} ${sig.btnPrimary}`} data-testid="lab-similar-compare"
                    onClick={() => onCompare(closest.slice(0, 4).map(c => c.date))}>
                    Compare the 4 closest
                  </button>
                )} />
            </>
          )}
        </div>
      </div>
    </div>
  )
}

