// app/src/pages/positioning/PositioningOverview.jsx — the Positioning tab's front page, top to bottom:
//   1. Summary strip    the composite in plain words, its gauge + 3-year percentile, the readings
//                       leaning hardest each way, and how many COT markets sit at an extreme
//   2. Who is crowded   one row per reading: fear ↔ greed track, its last year as a sparkline over
//                       its typical 3-year band, value + percentile, date (a row opens its view)
//      COT heatmap      every market × trader group by 3-year COT index (CotHeatmap.jsx)
//   3. Composite chart  the weekly composite vs the S&P 500, fear / greed zones shaded
//      What followed    S&P 500 returns after each composite zone, the current zone marked
// The math is positioningComposite.js; the history reads are useOverviewHistory.js.
import { useMemo, useState } from 'react'
import useSWR from 'swr'
import { lastGoodOptions } from '../../lib/lastGood'
import { Card, UnderlineTabs, sig } from '../breadth/signature/sigKit'
import { fmtDay, PRICE_LINE } from '../breadth/signature/sigFormat'
import styles from './Positioning.module.css'
import {
  fmtGaugeValue, fmtGaugeRank, fmtReadingDate, ageDays, LEAN_LABEL,
} from './positioningFormat'
import {
  compositeNow, compositeZone, compositePhrase, zoneCounts, zoneSentence, extremesOf,
  changeOver, forwardReturns, extremeMarkets, extremenessOf, FEAR_LINE, GREED_LINE,
} from './positioningComposite'
import useOverviewHistory from './useOverviewHistory'
import Sparkline from './Sparkline'
import CotHeatmap from './CotHeatmap'
import CompositeChart, { COMPOSITE_COLOR } from './CompositeChart'

const fetcher = url => fetch(url, { credentials: 'include' }).then(r => {
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  return r.json()
})

const STALE_DAYS = 14
const CHART_RANGES = [
  { value: '1y', label: '1Y' },
  { value: '3y', label: '3Y' },
  { value: '5y', label: '5Y' },
  { value: 'max', label: 'Max' },
]
const HORIZONS = [4, 13]

/** Where a reading lives in the tab: its COT market, or the Sentiment / Volatility view. */
function viewOfGauge(g) {
  if (g.kind === 'cot_index' && g.symbol) return { sub: 'cot', cot: g.symbol }
  if (g.key === 'vix_term' || g.key === 'skew') return { sub: 'volatility' }
  return { sub: 'sentiment' }
}

const toneOf = pos => (pos == null ? '' : pos <= 30 ? styles.toneFear : pos >= 70 ? styles.toneGreed : '')
const signedPct = v => (v == null ? '—' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)}%`)
const pctCls = v => (v == null ? sig.faint : v > 0 ? sig.up : v < 0 ? sig.down : '')
const cap = s => (s ? s.charAt(0).toUpperCase() + s.slice(1) : '')

function Track({ pos, label }) {
  const p = pos == null ? null : Math.max(0, Math.min(100, pos))
  return (
    <div
      className={styles.track}
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={p == null ? undefined : Math.round(p)}
    >
      <span className={styles.trackZoneLo} />
      <span className={styles.trackZoneHi} />
      <span className={styles.trackMid} />
      {p != null && <span className={styles.trackMarker} style={{ left: `${p}%` }} />}
    </div>
  )
}

// ── 1. Summary strip ──────────────────────────────────────────────────────────

function SummaryStrip({ gauges, composite, cotMarkets, hi, lo, onOpenGauge, onOpenCot }) {
  const now = compositeNow(gauges)
  const zone = compositeZone(now)
  const counts = zoneCounts(gauges)
  const lean = extremesOf(gauges)
  const month = composite ? changeOver(composite.values, 4) : null
  const ext = extremeMarkets(cotMarkets, hi, lo)
  const top = ext[0]
  const topGroup = top ? [...top.groups].sort((a, b) => Math.abs(b.index - 50) - Math.abs(a.index - 50))[0] : null
  const newest = gauges.map(g => g.date).filter(Boolean).sort().pop()

  const leanLine = (g, side) => (
    <button type="button" className={styles.sumLink} onClick={() => onOpenGauge(g)} title={`Open ${g.label}`}>
      <span className={styles.sumLinkSide}>{side}</span>
      <span className={styles.sumLinkName}>{g.label}</span>
      <span className={styles.sumLinkVal}>{fmtGaugeValue(g)} · {fmtGaugeRank(g)}</span>
    </button>
  )

  return (
    <section className={`${sig.card} ${styles.summary}`} aria-label="Positioning summary">
      <div className={styles.sumBlock}>
        <span className={sig.label}>Positioning{newest ? ` · ${fmtDay(newest)}` : ''}</span>
        <span className={`${sig.mid} ${styles.sumHeadline}`} data-testid="positioning-headline">
          {cap(compositePhrase(now))}
        </span>
        <span className={styles.sumSub}>{zoneSentence(counts)}</span>
      </div>

      <div className={`${styles.sumBlock} ${styles.sumGauge}`}>
        <span className={sig.label}>Sentiment composite</span>
        <div className={styles.sumGaugeRow}>
          <span className={sig.mid} data-testid="composite-score">{now == null ? '—' : Math.round(now)}</span>
          <div className={styles.sumTrack}>
            <Track pos={now} label={`Sentiment composite: ${zone ? zone.label : 'no reading'}`} />
            <div className={styles.trackEnds}>
              <span>Fear</span>
              <span className={styles.trackLean}>{zone ? zone.label : ''}</span>
              <span>Greed</span>
            </div>
          </div>
        </div>
        <span className={styles.sumSub}>
          {composite?.percentile != null
            ? `${fmtGaugeRank({ percentile: composite.percentile })} of its last 3 years`
            : 'Average of every reading’s 3-year position'}
          {month != null && Math.round(month) !== 0 && (
            <span className={month > 0 ? styles.toneGreedText : styles.toneFearText}>
              {' · '}{month > 0 ? '▲' : '▼'} {Math.abs(Math.round(month))} in 4 weeks
            </span>
          )}
        </span>
      </div>

      <div className={styles.sumBlock}>
        <span className={sig.label}>Leaning hardest</span>
        {lean.fear ? leanLine(lean.fear, 'Fear') : <span className={styles.sumSub}>Nothing leans fearful</span>}
        {lean.greed ? leanLine(lean.greed, 'Greed') : <span className={styles.sumSub}>Nothing leans greedy</span>}
      </div>

      <div className={styles.sumBlock}>
        <span className={sig.label}>COT extremes</span>
        <span className={sig.mid}>{ext.length}<span className={styles.sumOf}> of {cotMarkets.length} markets</span></span>
        {top && topGroup ? (
          <button type="button" className={styles.sumLink} onClick={() => onOpenCot(top.symbol)} title={`Open ${top.name} in COT`}>
            <span className={styles.sumLinkSide}>Most</span>
            <span className={styles.sumLinkName}>{top.name} · {topGroup.label.toLowerCase()}</span>
            <span className={styles.sumLinkVal}>{Math.round(topGroup.index)}</span>
          </button>
        ) : <span className={styles.sumSub}>No market at a 3-year extreme</span>}
      </div>
    </section>
  )
}

// ── 2. Who is crowded ─────────────────────────────────────────────────────────

function GaugeRow({ g, spark, onOpen }) {
  const pos = g.position == null ? null : Math.max(0, Math.min(100, g.position))
  const age = ageDays(g.date)
  const stale = age != null && age > STALE_DAYS
  const open = () => onOpen(g)
  return (
    <div
      className={`${styles.gaugeRow} ${styles.gaugeRowLink}`}
      data-testid={`gauge-${g.key}`}
      onClick={open}
      onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); open() } }}
      tabIndex={0}
      title={`Open ${g.label}`}
    >
      <div className={styles.gaugeName}>
        <span className={styles.gaugeLabel}>{g.label}</span>
        <span className={styles.gaugeNote}>{g.note}</span>
      </div>
      <div className={styles.trackWrap}>
        <Track pos={pos} label={`${g.label}: ${LEAN_LABEL[g.lean] || ''}`} />
        <div className={styles.trackEnds}>
          <span>Fear / short</span>
          <span className={styles.trackLean}>{LEAN_LABEL[g.lean] || ''}</span>
          <span>Greed / long</span>
        </div>
      </div>
      <div className={styles.gaugeSpark}>
        {spark ? (
          <Sparkline
            values={spark.values}
            band={spark.band}
            tone={toneOf(pos)}
            label={`${g.label}, last 12 months over its typical 3-year range`}
          />
        ) : <span className={styles.sparkEmpty} aria-hidden="true" />}
      </div>
      <div className={styles.gaugeValue}>
        <span className={styles.gaugeNum}>{fmtGaugeValue(g)}</span>
        <span className={styles.gaugeRank}>{fmtGaugeRank(g)}</span>
      </div>
      <div className={`${styles.gaugeDate} ${stale ? styles.gaugeDateStale : ''}`}
           title={stale ? `Last reading is ${age} days old` : undefined}>
        {fmtReadingDate(g.date)}
      </div>
    </div>
  )
}

// ── 3. What followed ──────────────────────────────────────────────────────────

function WhatFollowed({ composite, bars, loading }) {
  const rows = useMemo(
    () => (composite && bars?.length ? forwardReturns(composite.dates, composite.values, bars, HORIZONS) : null),
    [composite, bars],
  )
  const zone = compositeZone(composite?.now)
  const waiting = loading || (composite && bars == null)
  return (
    <Card title="What followed" meta="S&P 500 (SPY) after each composite zone" aria-label="What followed" className={styles.followCard}>
      {!rows ? (
        <div className={styles.empty}>{waiting ? 'Loading…' : 'Not enough history yet.'}</div>
      ) : (
        <>
          <table className={`${sig.table} ${styles.followTable}`} aria-label="What followed past readings like this one">
            <thead>
              <tr>
                <th scope="col">Composite</th>
                <th scope="col" className={sig.num}>Weeks</th>
                <th scope="col" className={sig.num}>1 month</th>
                <th scope="col" className={sig.num}>3 months</th>
                <th scope="col" className={sig.num} title="Share of 3-month windows that ended higher">Higher</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(r => {
                const isNow = zone && r.key === zone.key
                return (
                  <tr key={r.key} className={`${isNow ? styles.followNow : ''} ${r.key === 'all' ? styles.followAll : ''}`}
                      data-testid={`followed-${r.key.replace(' ', '-')}`}>
                    <td>
                      {r.label}
                      {isNow && <span className={`${sig.chip} ${styles.nowChip}`}>Now</span>}
                    </td>
                    <td className={`${sig.num} ${sig.muted}`}>{r.n || '—'}</td>
                    <td className={`${sig.num} ${pctCls(r.avg[4])}`}>{signedPct(r.avg[4])}</td>
                    <td className={`${sig.num} ${pctCls(r.avg[13])}`}>{signedPct(r.avg[13])}</td>
                    <td className={`${sig.num} ${sig.muted}`}>{r.up[13] == null ? '—' : `${Math.round(r.up[13])}%`}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          <p className={`${sig.hint} ${styles.cardFoot}`}>
            Average S&amp;P 500 return after each weekly reading since {fmtDay(composite.dates[0])}; “Higher” is the
            share of 3-month windows that ended up. The windows overlap, so read this as history, not odds.
          </p>
        </>
      )}
    </Card>
  )
}

// ── The page ──────────────────────────────────────────────────────────────────

export const OVERVIEW_URL = '/api/positioning/overview'

export default function PositioningOverview({ onOpenCot, onOpenView }) {
  // (owner 2026-12-10) the last overview paints at once; a restart's 503 is retried behind it (lib/lastGood)
  const { data, error } = useSWR(OVERVIEW_URL, fetcher,
    lastGoodOptions(OVERVIEW_URL, { revalidateOnFocus: false }, d => Array.isArray(d?.gauges)))
  const [range, setRange] = useState('3y')
  const gauges = useMemo(() => data?.gauges || [], [data])
  const hist = useOverviewHistory(gauges)

  if (error && !data) return <div className={styles.error}>Could not load positioning ({error.message}).</div>
  if (!data) return <div className={styles.loading}>Loading…</div>

  const hi = data.thresholds?.hi ?? 90
  const lo = data.thresholds?.lo ?? 10
  const hasAll = Array.isArray(data.cot_markets) && data.cot_markets.length > 0
  const markets = hasAll ? data.cot_markets : [...(data.cot_extremes || [])]
    .sort((a, b) => (b.extremeness ?? extremenessOf(b)) - (a.extremeness ?? extremenessOf(a)))
  const openCot = sym => onOpenCot?.(sym)
  const openGauge = g => {
    const v = viewOfGauge(g)
    if (v.sub === 'cot') openCot(v.cot)
    else onOpenView?.(v.sub)
  }

  return (
    <div className={styles.overview}>
      <SummaryStrip
        gauges={gauges}
        composite={hist.composite}
        cotMarkets={markets}
        hi={hi}
        lo={lo}
        onOpenGauge={openGauge}
        onOpenCot={openCot}
      />

      <div className={styles.ovMid}>
        <Card
          title="Who is crowded"
          meta={`Each reading ranked against its last ${data.window_years} years`}
          aria-label="Who is crowded"
          className={styles.gaugeCard}
        >
          <div className={`${styles.gaugeRow} ${styles.gaugeHeadRow}`} aria-hidden="true">
            <span>Reading</span>
            <span>Where it sits</span>
            <span>Last 12 months</span>
            <span className={styles.alignEnd}>Now</span>
            <span className={styles.alignEnd}>Date</span>
          </div>
          <div className={styles.gaugeList}>
            {gauges.map(g => <GaugeRow key={g.key} g={g} spark={hist.sparks[g.key]} onOpen={openGauge} />)}
          </div>
          <p className={`${sig.hint} ${styles.cardFoot}`}>
            The shaded band is each reading’s typical range (its middle 80%) over 3 years; the dot is now.
            {data.missing?.length > 0 && ` Not available: ${data.missing.map(m => m.label).join(', ')}.`}
          </p>
        </Card>

        <CotHeatmap markets={markets} extremesOnly={!hasAll} hi={hi} lo={lo} onOpenCot={onOpenCot ? openCot : undefined} />
      </div>

      <div className={styles.ovLow}>
        <Card
          title="Sentiment composite vs S&P 500"
          meta={hist.composite ? `Weekly average of ${hist.composite.readings} readings’ 3-year positions` : undefined}
          right={<UnderlineTabs small ariaLabel="Composite range" value={range} options={CHART_RANGES} onChange={setRange} />}
          aria-label="Sentiment composite vs S&P 500"
          className={styles.compCard}
        >
          <div className={styles.legend}>
            <span className={styles.legendItem}>
              <span className={styles.legendSwatch} style={{ background: COMPOSITE_COLOR }} />
              Composite (0 fear · 100 greed)
            </span>
            <span className={styles.legendItem}>
              <span className={styles.legendSwatch} style={{ background: PRICE_LINE }} />
              S&amp;P 500 (SPY), right axis
            </span>
            <span className={`${styles.legendItem} ${styles.legendHint}`}>
              Shaded: fear zone below {FEAR_LINE}, greed zone above {GREED_LINE}
            </span>
          </div>
          <div className={styles.compChart}>
            {hist.loading ? <div className={styles.loading}>Loading history…</div>
              : hist.error ? <div className={styles.error}>Could not load the history ({hist.error}).</div>
                : hist.composite ? <CompositeChart dates={hist.composite.dates} values={hist.composite.values} bars={hist.bars} range={range} />
                  : <div className={styles.empty}>Not enough history yet.</div>}
          </div>
        </Card>

        <WhatFollowed composite={hist.composite} bars={hist.bars} loading={hist.loading} />
      </div>
    </div>
  )
}
