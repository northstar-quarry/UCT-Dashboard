/**
 * BrokerEquityCurve — the REAL account-value chart, drawn from the daily
 * net-liquidation snapshots the sync has been writing all along
 * (`GET /api/j2/broker/equity-curve` over j2_broker_equity_snapshots —
 * 1,514 rows backfilled 2026-08-20, one appended per sync day since).
 *
 * Self-gating: renders null with fewer than 2 points (manual-only accounts
 * never see an empty card). When a live net-liq is supplied (Open positions
 * streaming summary), today's LIVE value is appended as a dashed gold point —
 * labeled live, never blended into the recorded history.
 *
 * `compact` renders the Analytics variant (shorter, same data).
 */

import { useMemo, useState } from 'react'
import ReactECharts from 'echarts-for-react'
import useMobileSWR from '../../../../hooks/useMobileSWR'
import { withAlpha } from '../../../../lib/theme'
import { useChartInk } from '../../lib/chartInk'
import styles from './BrokerEquityCurve.module.css'

const fetcher = (url) =>
  fetch(url, { credentials: 'include' }).then((r) => {
    if (!r.ok) throw new Error(`${r.status}`)
    return r.json()
  })

const RANGES = [
  { key: '1M', days: 31 },
  { key: '3M', days: 93 },
  { key: '1Y', days: 366 },
  { key: 'ALL', days: 1830 },
]

const usd = (v) => (v == null ? '—' : `$${Number(v).toLocaleString(undefined, { maximumFractionDigits: 2 })}`)

export default function BrokerEquityCurve({ liveNetLiq = null, compact = false }) {
  const [range, setRange] = useState('3M')
  const ink = useChartInk()
  const days = RANGES.find((r) => r.key === range)?.days ?? 93

  const { data } = useMobileSWR(
    `/api/j2/broker/equity-curve?days=${days}`, fetcher,
    { revalidateOnFocus: false, refreshInterval: 0 },
  )
  const points = Array.isArray(data?.points) ? data.points : []

  const option = useMemo(() => {
    if (points.length < 2) return null
    const dates = points.map((p) => p.date)
    const equity = points.map((p) => p.equity)
    const first = equity.find((v) => v != null)
    const last = [...equity].reverse().find((v) => v != null)
    const up = last != null && first != null && last >= first
    const lineColor = up ? ink.up : ink.down

    // Live "now" point — dashed, separate series, never merged into history.
    let liveSeries = null
    if (liveNetLiq != null && Number.isFinite(liveNetLiq)) {
      dates.push('now')
      liveSeries = new Array(equity.length).fill(null)
      liveSeries[liveSeries.length - 1] = last
      liveSeries.push(liveNetLiq)
      equity.push(null)
    }

    return {
      grid: { left: 8, right: 12, top: 12, bottom: 24, containLabel: true },
      tooltip: {
        trigger: 'axis',
        backgroundColor: ink.raised,
        borderColor: ink.edge,
        textStyle: { color: ink.bright, fontSize: 12 },
        formatter: (params) => {
          const p = points[params[0]?.dataIndex]
          if (!p) {
            return `<b>now</b><br/>Live net-liq: ${/* privacy: chart tooltip; the chart is blurred, pointer-events off */ usd(liveNetLiq)}`
          }
          return `<b>${p.date}</b><br/>Equity: ${/* privacy: chart tooltip; the chart is blurred, pointer-events off */ usd(p.equity)}<br/>` +
            `Cash: ${/* privacy: chart tooltip; the chart is blurred, pointer-events off */ usd(p.cash)} · Positions: ${usd(p.marketValue)}`
        },
      },
      xAxis: {
        type: 'category', data: dates, boundaryGap: false,
        axisLine: { lineStyle: { color: ink.edge } },
        axisLabel: { color: ink.text, fontSize: 10 },
      },
      yAxis: {
        type: 'value', scale: true,
        splitLine: { lineStyle: { color: ink.rule } },
        axisLabel: { color: ink.text, fontSize: 10, formatter: (v) => `$${/* privacy: chart axis; the chart is blurred (data-private-chart) */ (v / 1000).toFixed(v >= 10000 ? 0 : 1)}k` },
      },
      series: [
        {
          name: 'Account value', type: 'line', data: equity,
          smooth: true, symbol: 'none',
          lineStyle: { color: lineColor, width: 2 },
          areaStyle: {
            color: {
              type: 'linear', x: 0, y: 0, x2: 0, y2: 1,
              colorStops: [
                { offset: 0, color: withAlpha(lineColor, 0.25) },
                { offset: 1, color: withAlpha(lineColor, 0) },
              ],
            },
          },
        },
        ...(liveSeries ? [{
          name: 'Live', type: 'line', data: liveSeries, connectNulls: true,
          symbol: 'circle', symbolSize: 7,
          lineStyle: { color: ink.gold, type: 'dashed' },
          itemStyle: { color: ink.gold },
        }] : []),
      ],
    }
  }, [points, liveNetLiq, ink])

  if (!option) return null

  const first = points.find((p) => p.equity != null)
  const last = [...points].reverse().find((p) => p.equity != null)
  const cur = (liveNetLiq != null && Number.isFinite(liveNetLiq)) ? liveNetLiq : last?.equity
  const change = (cur != null && first?.equity != null) ? cur - first.equity : null
  const changePct = (change != null && first.equity > 0) ? change / first.equity : null

  return (
    <div className={`${styles.card} ${compact ? styles.compact : ''}`}>
      <div className={styles.head}>
        <div className={styles.titleWrap}>
          <h4 className={styles.title}>Account value</h4>
          {change != null && (
            <span className={`${styles.change} ${change >= 0 ? styles.pos : styles.neg}`}>
              {change >= 0 ? '+' : '-'}${Math.abs(change).toLocaleString(undefined, { maximumFractionDigits: 0 })}
              {changePct != null && ` (${(changePct * 100).toFixed(1)}%)`}
              <span className={styles.rangeNote}> {range}</span>
            </span>
          )}
        </div>
        <div className={styles.pills}>
          {RANGES.map((r) => (
            <button
              key={r.key}
              type="button"
              className={`${styles.pill} ${range === r.key ? styles.pillOn : ''}`}
              onClick={() => setRange(r.key)}
            >
              {r.key}
            </button>
          ))}
        </div>
      </div>
      <div data-private-chart><ReactECharts option={option} style={{ height: compact ? 180 : 240 }} notMerge /></div>
      <p className={styles.footnote}>
        Real broker net-liquidation, one point per synced day
        {liveNetLiq != null ? ' · gold point = live' : ''}.
      </p>
    </div>
  )
}
