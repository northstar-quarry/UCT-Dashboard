import { useCallback, useMemo } from 'react'
import useSWR from 'swr'
import useMobileSWR from '../../../hooks/useMobileSWR'
import jsonFetcher from '../../../utils/jsonFetcher'
import { PANEL_POINT_LIMIT, setCustomDefs } from './intradayPanels'

/**
 * Custom breadth metrics (owner 2026-12-04): the member's own metrics, built in plain English and counted by
 * the server every minute (api/services/breadth_custom.py, routes /api/breadth-monitor/custom…).
 *
 *   useCustomMetrics()      the member's list (it also fills the panel catalog, intradayPanels.setCustomDefs),
 *                           plus create / remove
 *   useCustomPaths(ids, p)  each metric's line over the latest recorded session, in the session-path shape
 *   compileMetric(text)     plain English → { ok, rule, name, readback, now } | { ok: false, reason }
 *   previewMetric(rule)     an edited rule → { ok, rule, readback, now }
 */
export const CUSTOM_URL = '/api/breadth-monitor/custom'
const EMPTY = Object.freeze([])

async function send(url, method, body) {
  const r = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  let data = null
  try { data = await r.json() } catch { /* an empty body */ }
  if (!r.ok) {
    const err = new Error(typeof data?.detail === 'string' ? data.detail : `HTTP ${r.status}`)
    err.status = r.status
    throw err
  }
  return data
}

export const compileMetric = text => send(`${CUSTOM_URL}/compile`, 'POST', { text })
export const previewMetric = rule => send(`${CUSTOM_URL}/preview`, 'POST', { rule })
/** The Breadth Lab: a question → { ok, rule, name, readback, now, points, open, members } in one call. */
export const askBreadth = text => send(`${CUSTOM_URL}/ask`, 'POST', { text })
/** A Lab starter, previewed the same way (its rule is the server's own: nothing to compile). */
export const askStarter = id => send(`${CUSTOM_URL}/ask`, 'POST', { starter: id })

/** The Breadth Lab's live starters, one call: { date, starters: [{ id, name, rule, measure, readback, points, value }] }. */
export function useStarters(poll) {
  const { data } = useMobileSWR(`${CUSTOM_URL}/starters`, jsonFetcher, {
    refreshInterval: poll ? 60_000 : 0, revalidateOnFocus: poll, keepPreviousData: true, shouldRetryOnError: false,
  })
  return Array.isArray(data?.starters) ? data.starters : EMPTY
}

export default function useCustomMetrics() {
  const { data, error, mutate } = useSWR(CUSTOM_URL, jsonFetcher, {
    revalidateOnFocus: false, shouldRetryOnError: false,
  })
  const metrics = Array.isArray(data?.metrics) ? data.metrics : EMPTY
  // the catalog learns the member's metrics before anything below reads it (idempotent)
  useMemo(() => setCustomDefs(metrics), [metrics])
  const create = useCallback(async payload => {
    const m = await send(CUSTOM_URL, 'POST', payload)
    await mutate()
    return m
  }, [mutate])
  const remove = useCallback(async id => {
    await send(`${CUSTOM_URL}/${id}`, 'DELETE')
    await mutate()
  }, [mutate])
  return { metrics, max: data?.max ?? 12, loaded: data !== undefined || error !== undefined, create, remove }
}

const pathUrl = key => `${CUSTOM_URL}/${key.slice('custom:'.length)}/path?limit=${PANEL_POINT_LIMIT}`

async function fetchPaths(swrKey) {
  const ids = swrKey.slice('custom-paths|'.length).split(',')
  const out = await Promise.all(ids.map(id => jsonFetcher(pathUrl(id)).catch(() => null)))
  return out.filter(Boolean)
}

/** Every custom metric in use, one request each, re-read each minute while the session is live. */
export function useCustomPaths(ids, poll) {
  const key = ids.length ? `custom-paths|${[...ids].sort().join(',')}` : null
  const { data } = useMobileSWR(key, fetchPaths, {
    refreshInterval: poll ? 60_000 : 0,
    revalidateOnFocus: poll,
    keepPreviousData: true,
    shouldRetryOnError: false,
  })
  return Array.isArray(data) ? data : EMPTY        // anything but a list (a mocked or odd answer) draws nothing
}
