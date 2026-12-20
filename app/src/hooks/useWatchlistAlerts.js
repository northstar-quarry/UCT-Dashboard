import useSWR, { mutate as globalMutate } from 'swr'
import { useAuth } from '../context/AuthContext'
import { failureDetail, readSuccessBody } from '../lib/responseBody'

const fetcher = url => fetch(url).then(r => r.ok ? r.json() : [])

// The Alerts widget reads '/api/watchlist-alerts?active_only=false'; this hook (bell,
// chart menus, TickerActions) reads '/api/watchlist-alerts'. A create/delete from ANY
// caller must refresh EVERY watchlist-alerts cache — otherwise the Alerts widget won't
// show a chart-menu-created alert until a manual refresh. Revalidate by key prefix.
const ALERTS_WIDGET_KEY = '/api/watchlist-alerts?active_only=false'
const revalidateAllAlerts = () =>
  globalMutate(k => typeof k === 'string' && k.startsWith('/api/watchlist-alerts'))

/**
 * THE ONE WRITER OF A PRICE, LINE OR TRENDLINE ALERT (2026-12-12): what the server answered, as a value.
 *
 * ⚰️ Every create surface posted by itself, ignored the answer and said "Alert set". An alert on SPX or VIX was stored, never
 * checked, and the member was told it was watching. The server now refuses a symbol it cannot check
 * (api/services/alert_checkability.py) and says why: say "set" only on `ok`, show `error` else (lib/priceAlert.js).
 *
 * @param {object} body the route's `AlertCreate` fields
 * @returns {Promise<{ok: true, alert: object|null} | {ok: false, error: string}>} never throws, never null
 */
export async function createPriceAlert(body) {
  let res
  try {
    res = await fetch('/api/watchlist-alerts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  } catch {
    return { ok: false, error: 'Alert not set: could not reach the server. Check your connection and try again.' }
  }
  if (!res?.ok) {
    const detail = res ? await failureDetail(res) : null
    return { ok: false, error: detail || `Alert not set: the server refused it (${res?.status ?? 'no answer'}).` }
  }
  // An unreadable body on a success skips only the instant row: the revalidation reads the truth (TERM-033).
  const read = await readSuccessBody(res)
  const alert = read.ok && read.body?.id ? read.body : null
  if (alert) globalMutate(ALERTS_WIDGET_KEY, (cur) => (Array.isArray(cur) ? [alert, ...cur] : cur), { revalidate: true })
  revalidateAllAlerts()
  return { ok: true, alert }
}

/**
 * X1 (2026-12-20): change an ARMED alert's level and side (`PATCH /api/watchlist-alerts/{id}`) — the chart's
 * alert card. Same answer shape as `createPriceAlert`. The server refuses (409, its sentence comes back as `error`)
 * an alert that already went off (a record: set it again instead) and one bound to a drawing (move the line).
 * @returns {Promise<{ok: true, alert: object|null} | {ok: false, error: string}>} never throws
 */
export async function editPriceAlert(alertId, { target_price, direction }) {
  let res
  try {
    res = await fetch(`/api/watchlist-alerts/${encodeURIComponent(alertId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target_price, direction }),
    })
  } catch {
    return { ok: false, error: 'Not saved: could not reach the server. Check your connection and try again.' }
  }
  if (!res?.ok) {
    const detail = res ? await failureDetail(res) : null
    return { ok: false, error: detail || `Not saved: the server refused it (${res?.status ?? 'no answer'}).` }
  }
  const read = await readSuccessBody(res)
  revalidateAllAlerts()
  return { ok: true, alert: read.ok && read.body?.id ? read.body : null }
}

/** Delete one alert (any state). `true` when the server removed it. Never throws. */
export async function deletePriceAlert(alertId) {
  try {
    const res = await fetch(`/api/watchlist-alerts/${encodeURIComponent(alertId)}`, { method: 'DELETE' })
    globalMutate(ALERTS_WIDGET_KEY,
      cur => (Array.isArray(cur) ? cur.filter(a => a.id !== alertId) : cur), { revalidate: true })
    revalidateAllAlerts()
    return !!res?.ok
  } catch { return false }
}

export default function useWatchlistAlerts() {
  const { user } = useAuth()
  const { data } = useSWR(user ? '/api/watchlist-alerts' : null, fetcher, {
    refreshInterval: 30000,
    dedupingInterval: 10000,
  })

  const alerts = Array.isArray(data) ? data : []

  /** `{ok: true}` or `{ok: false, error}`: say "set" only on `ok` (`createPriceAlert`). */
  function createAlert(sym, targetPrice, direction) {
    return createPriceAlert({ sym, target_price: targetPrice, direction })
  }

  async function deleteAlert(alertId) {
    try {
      await fetch(`/api/watchlist-alerts/${alertId}`, { method: 'DELETE' })
      globalMutate(ALERTS_WIDGET_KEY,
        cur => (Array.isArray(cur) ? cur.filter(a => a.id !== alertId) : cur), { revalidate: true })
      revalidateAllAlerts()
    } catch { /* non-fatal */ }
  }

  function getAlertsForSym(sym) {
    return alerts.filter(a => a.sym === sym?.toUpperCase() && a.is_active)
  }

  function hasAlert(sym) {
    return alerts.some(a => a.sym === sym?.toUpperCase() && a.is_active)
  }

  return { alerts, createAlert, deleteAlert, getAlertsForSym, hasAlert }
}
