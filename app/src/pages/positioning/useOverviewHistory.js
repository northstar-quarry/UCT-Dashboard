// app/src/pages/positioning/useOverviewHistory.js — the history behind the Overview:
// every percentile reading's full series (one /api/positioning/series read, range max), the
// COT rows of the COT gauges' markets (the COT view's own cached read) and SPY weekly bars
// (asked for only after the readings land, like SeriesView). From them: each reading's
// sparkline + typical band, and the weekly sentiment composite with its 3-year percentile.
import { useEffect, useMemo, useState } from 'react'
import { cachedJson, cachedValue, rowsUrl, subscribeFresh } from '../cot/cotCache'
import { priceUrlFor } from './positioningFormat'
import {
  readingPositions, cotPositions, compositeSeries, compositeNow, percentileRank,
  weeklyGrid, yearsBefore, trailingPoints, typicalBand, cotBand, COT_WEEKS,
} from './positioningComposite'

const HISTORY_YEARS = 16

function useCachedJson(url, enabled = true) {
  const [answers, setAnswers] = useState({})
  const ans = url ? (answers[url] ?? cachedValue(url) ?? null) : null
  const known = !!ans
  // a kept answer painted first: the fresh one replaces it when it lands (cotCache.subscribeFresh)
  useEffect(() => (url ? subscribeFresh((u, v) => { if (u === url) setAnswers(a => ({ ...a, [u]: v })) }) : undefined), [url])
  useEffect(() => {
    if (!url || !enabled || known) return undefined
    let cancelled = false
    cachedJson(url)
      .then(v => { if (!cancelled) setAnswers(a => ({ ...a, [url]: v })) })
      .catch(e => { if (!cancelled) setAnswers(a => ({ ...a, [url]: { error: e.message, body: null } })) })
    return () => { cancelled = true }
  }, [url, enabled, known])
  return ans
}

/** Rows of a COT read in either shape (the API answers an array). */
function rowsOf(body) {
  if (Array.isArray(body)) return body
  if (Array.isArray(body?.rows)) return body.rows
  return []
}

export default function useOverviewHistory(gauges) {
  const pctGauges = useMemo(() => (gauges || []).filter(g => g.kind !== 'cot_index'), [gauges])
  const cotGauges = useMemo(() => (gauges || []).filter(g => g.kind === 'cot_index' && g.symbol), [gauges])
  const keys = pctGauges.map(g => g.key).join(',')
  const seriesUrl = keys ? `/api/positioning/series?keys=${keys}&range=max` : null
  const seriesAns = useCachedJson(seriesUrl)
  const cotSyms = [...new Set(cotGauges.map(g => g.symbol))]
  // Two fixed slots (the overview has ES and NQ); hooks cannot loop over a changing list.
  const cotA = useCachedJson(cotSyms[0] ? rowsUrl(cotSyms[0]) : null)
  const cotB = useCachedJson(cotSyms[1] ? rowsUrl(cotSyms[1]) : null)
  const priceAns = useCachedJson(priceUrlFor('5y'), !!seriesAns)

  const series = seriesAns?.body?.series || null
  const cotRows = useMemo(() => {
    const out = {}
    if (cotSyms[0] && cotA?.body) out[cotSyms[0]] = rowsOf(cotA.body)
    if (cotSyms[1] && cotB?.body) out[cotSyms[1]] = rowsOf(cotB.body)
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cotA, cotB, cotSyms.join(',')])
  const bars = priceAns ? (Array.isArray(priceAns.body?.bars) ? priceAns.body.bars : []) : null

  // Sparklines: the trailing year of each reading and its typical (10th..90th) 3-year band.
  const sparks = useMemo(() => {
    const out = {}
    for (const g of pctGauges) {
      const pts = series?.[g.key]?.points
      if (!pts?.length) continue
      out[g.key] = { values: trailingPoints(pts, 1).map(p => p.v), band: typicalBand(pts) }
    }
    for (const g of cotGauges) {
      const rows = cotRows[g.symbol]
      if (!rows?.length) continue
      const vals = rows.map(r => r.large_spec_net).filter(Number.isFinite)
      out[g.key] = { values: vals.slice(-52), band: cotBand(vals.slice(-COT_WEEKS)) }
    }
    return out
  }, [pctGauges, cotGauges, series, cotRows])

  // The weekly composite: each reading's position on a weekly grid, averaged. The percentile
  // readings (the heavy part, ~0.2 s over full history) and the COT readings are separate memos,
  // and the average waits for the COT reads so the line is drawn once, with every reading.
  const last = useMemo(() => (gauges || []).map(g => g.date).filter(Boolean).sort().pop() || null, [gauges])
  const grid = useMemo(() => (last ? weeklyGrid(last, yearsBefore(last, HISTORY_YEARS)) : null), [last])
  const pctLists = useMemo(() => {
    if (!series || !grid) return null
    return pctGauges
      .filter(g => series[g.key]?.points?.length)
      .map(g => readingPositions(series[g.key].points, g.direction ?? 1, grid))
  }, [series, grid, pctGauges])
  const cotDone = (!cotSyms[0] || !!cotA) && (!cotSyms[1] || !!cotB)
  const cotLists = useMemo(() => {
    if (!grid || !cotDone) return null
    return cotGauges
      .filter(g => cotRows[g.symbol]?.length)
      .map(g => cotPositions(cotRows[g.symbol], 'large_spec_net', grid))
  }, [grid, cotDone, cotGauges, cotRows])

  const composite = useMemo(() => {
    if (!pctLists || !cotLists || !grid) return null
    const lists = [...pctLists, ...cotLists]
    if (!lists.length) return null
    const values = compositeSeries(lists, Math.ceil(gauges.length / 2))
    // Today's point is the gauges' own average, so the chart ends where the summary reads.
    const now = compositeNow(gauges)
    if (now != null) values[values.length - 1] = now
    const start = values.findIndex(v => v != null)
    if (start < 0) return null
    const dates = grid.slice(start)
    const vals = values.slice(start)
    const floor = yearsBefore(last, 3)
    const window = vals.filter((v, i) => v != null && dates[i] > floor)
    return {
      dates,
      values: vals,
      now,
      percentile: now == null ? null : percentileRank(window, now),
      readings: lists.length,
    }
  }, [pctLists, cotLists, grid, gauges, last])

  return {
    loading: !seriesAns || !cotDone,
    error: seriesAns?.error || null,
    sparks,
    composite,
    bars,
  }
}
