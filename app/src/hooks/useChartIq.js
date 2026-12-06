// app/src/hooks/useChartIq.js — the Chart IQ read of one daily chart (GET /api/chart-iq/{sym}).
//
// The engine reads DAILY bars, so the request is made only on a daily chart and only while `enabled` (the toggle is on and the
// viewer is allowed): otherwise the SWR key is null and nothing is fetched. The read changes once a session, so there is no
// polling; the server caches it too.
import { useSyncExternalStore } from 'react'
import useSWR from 'swr'
import { CHART_IQ_TFS } from '../components/chart/chartIq/chartIqPlan'

// A failed read carries the server's reason (`detail`) and status, so the panel can say WHY instead of a bare failure.
const fetcher = (url) =>
  fetch(url, { credentials: 'include' }).then(async (r) => {
    if (!r.ok) {
      let detail = ''
      try { detail = (await r.json())?.detail || '' } catch { /* not JSON */ }
      const e = new Error(detail || `HTTP ${r.status}`)
      e.status = r.status
      e.detail = typeof detail === 'string' ? detail : ''
      throw e
    }
    return r.json()
  })

// Which engine to ask for: 'v5' (the rebuilt engine, the default since 2026-12-05) or '' (v4, kept to compare). Only a
// chosen v4 is stored ('v4'); anything else, an old saved 'v5' included, is v5. Kept in localStorage so it survives a reload;
// a change re-keys every open chart's read at once.
const ENGINE_KEY = 'uct.chartIq.engine'
const ENGINE_EVENT = 'uct-chart-iq-engine'

export function getChartIqEngine() {
  try { return window.localStorage.getItem(ENGINE_KEY) === 'v4' ? '' : 'v5' } catch { return 'v5' }
}

export function setChartIqEngine(engine) {
  try {
    if (engine === 'v5') window.localStorage.removeItem(ENGINE_KEY)
    else window.localStorage.setItem(ENGINE_KEY, 'v4')
  } catch { /* storage unavailable: the switch simply does not stick */ }
  window.dispatchEvent(new Event(ENGINE_EVENT))
}

function subscribeEngine(cb) {
  window.addEventListener(ENGINE_EVENT, cb)
  window.addEventListener('storage', cb)
  return () => { window.removeEventListener(ENGINE_EVENT, cb); window.removeEventListener('storage', cb) }
}

export function useChartIqEngine() {
  return useSyncExternalStore(subscribeEngine, getChartIqEngine, () => 'v5')
}

// "Chart like XYZ trader" (v5 only): which style's drawings to show. '' = every style (the default, overbuild first).
// The server validates the name (api/services/chart_iq/v5/styles.py STYLES); kept in localStorage like the engine.
export const CHART_IQ_STYLES = [['', 'Everything'], ['team', 'UCT team'], ['kell', 'Oliver Kell'], ['minervini', 'Mark Minervini'],
  ['qullamaggie', 'Qullamaggie'], ['drendel', 'Drendel (gaps)'], ['swing', 'Swing S/R']]
const STYLE_KEY = 'uct.chartIq.style'

export function getChartIqStyle() {
  try {
    const s = window.localStorage.getItem(STYLE_KEY) || ''
    return CHART_IQ_STYLES.some(([id]) => id === s) ? s : ''
  } catch { return '' }
}

export function setChartIqStyle(style) {
  try {
    if (style) window.localStorage.setItem(STYLE_KEY, style)
    else window.localStorage.removeItem(STYLE_KEY)
  } catch { /* storage unavailable: the choice simply does not stick */ }
  window.dispatchEvent(new Event(ENGINE_EVENT))
}

export function useChartIqStyle() {
  return useSyncExternalStore(subscribeEngine, getChartIqStyle, () => '')
}

export function chartIqKey(sym, tf, enabled, engine = '', style = '') {
  if (!(enabled && sym && CHART_IQ_TFS.includes(String(tf || '')))) return null
  const url = `/api/chart-iq/${encodeURIComponent(String(sym).toUpperCase())}`
  if (engine !== 'v5') return url
  return style ? `${url}?engine=v5&style=${encodeURIComponent(style)}` : `${url}?engine=v5`
}

export function chartIqRetry(error, _key, _config, revalidate, { retryCount }) {
  if (error?.status !== 503 || retryCount >= 3) return
  setTimeout(() => revalidate({ retryCount }), 4000)
}

export function useChartIq(sym, tf, enabled) {
  const engine = useChartIqEngine()
  const style = useChartIqStyle()
  const { data, error, isLoading } = useSWR(chartIqKey(sym, tf, enabled, engine, style), fetcher, {
    revalidateOnFocus: false,
    dedupingInterval: 60_000,
    // A 503 means the server was still computing a cold read past its timeout: it keeps going and caches the rows, so the
    // retry a few seconds later is fast. Only 503 is retried (twice); any other failure shows its reason at once.
    onErrorRetry: chartIqRetry,
  })
  return { data: data || null, error: error || null, isLoading }
}

export default useChartIq
