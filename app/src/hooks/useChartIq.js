// app/src/hooks/useChartIq.js — the Chart IQ read of one daily chart (GET /api/chart-iq/{sym}?engine=v6).
//
// The engine reads DAILY bars, so the request is made only on a daily (or weekly) chart and only while `enabled` (the toggle
// is on and the viewer is allowed): otherwise the SWR key is null and nothing is fetched. The read changes once a session,
// so there is no polling; the server caches it too.
//
// Engine: v6 for everyone (BUILD-PLAN 1.2). The member engine switch and the "chart like" styles are gone. One admin
// override stays until the owner signs off (U10): `?ciq=v5` (or `?ciq=v4`) in the page URL asks the old engine for a
// comparison and is remembered under the existing key `uct.chartIq.engine`; `?ciq=v6` clears it. The server decides who
// may use the override. The key's old value from the removed member switch ('v4', written by anyone) is read and ignored,
// so no member is left on the old engine by a stale choice.
import { useSyncExternalStore } from 'react'
import useSWR from 'swr'
import { CHART_IQ_TFS } from '../components/chart/chartIq/chartIqPlan'

export const CHART_IQ_ENGINE = 'v6'
const OVERRIDES = ['v5', 'v4']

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

const ENGINE_KEY = 'uct.chartIq.engine'
const ENGINE_EVENT = 'uct-chart-iq-engine'
const STORED = (e) => `admin:${e}`

/** The engine to ask for: 'v6', or an admin override ('v5' | 'v4') from `?ciq=` (remembered) or the remembered value. */
export function getChartIqEngine(search) {
  try {
    const q = new URLSearchParams(search != null ? search : window.location.search).get('ciq')
    if (q) {
      const want = String(q).toLowerCase()
      if (OVERRIDES.includes(want)) { window.localStorage.setItem(ENGINE_KEY, STORED(want)); return want }
      window.localStorage.removeItem(ENGINE_KEY)
      return CHART_IQ_ENGINE
    }
    const s = window.localStorage.getItem(ENGINE_KEY) || ''
    const hit = OVERRIDES.find((e) => s === STORED(e))
    return hit || CHART_IQ_ENGINE                         // '' or the removed member switch's 'v4': v6
  } catch { return CHART_IQ_ENGINE }
}

function subscribeEngine(cb) {
  window.addEventListener(ENGINE_EVENT, cb)
  window.addEventListener('storage', cb)
  window.addEventListener('popstate', cb)
  return () => {
    window.removeEventListener(ENGINE_EVENT, cb); window.removeEventListener('storage', cb); window.removeEventListener('popstate', cb)
  }
}

export function useChartIqEngine() {
  return useSyncExternalStore(subscribeEngine, () => getChartIqEngine(), () => CHART_IQ_ENGINE)
}

export function chartIqKey(sym, tf, enabled, engine = CHART_IQ_ENGINE) {
  if (!(enabled && sym && CHART_IQ_TFS.includes(String(tf || '')))) return null
  const e = OVERRIDES.includes(engine) ? engine : CHART_IQ_ENGINE
  return `/api/chart-iq/${encodeURIComponent(String(sym).toUpperCase())}?engine=${e}`
}

export function chartIqRetry(error, _key, _config, revalidate, { retryCount }) {
  if (error?.status !== 503 || retryCount >= 3) return
  setTimeout(() => revalidate({ retryCount }), 4000)
}

export function useChartIq(sym, tf, enabled) {
  const engine = useChartIqEngine()
  const { data, error, isLoading } = useSWR(chartIqKey(sym, tf, enabled, engine), fetcher, {
    revalidateOnFocus: false,
    dedupingInterval: 60_000,
    // A 503 means the server was still computing a cold read past its timeout: it keeps going and caches the rows, so the
    // retry a few seconds later is fast. Only 503 is retried (twice); any other failure shows its reason at once.
    onErrorRetry: chartIqRetry,
  })
  return { data: data || null, error: error || null, isLoading }
}

export default useChartIq
