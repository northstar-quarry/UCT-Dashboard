// X1 (2026-12-20): edit and delete one price alert — the chart's alert card and the /alerts page. Kept out of
// useWatchlistAlerts.js (which the always-loaded bell imports) so the first-paint bundle does not carry them.
import { failureDetail, readSuccessBody } from '../lib/responseBody'
import { dropFromLists, revalidateAllAlerts } from './useWatchlistAlerts'

/**
 * X1 (2026-12-20): change an ARMED alert's level and side (`PATCH /api/watchlist-alerts/{id}`) — the chart's
 * alert card. Same answer shape as `createPriceAlert`. The server refuses (409, its sentence comes back as `error`)
 * an alert that already went off (a record: set it again instead) and one bound to a drawing (move the line).
 * @returns {Promise<{ok: true, alert: object|null} | {ok: false, error: string}>} never throws
 */
export async function editPriceAlert(alertId, { target_price, direction, expires_at, repeat, note, template_id }) {
  // Audit #10: the phone's alert sheet also sends `repeat` and `expires_at` (null clears it). A key left undefined
  // is left out of the body, which the server reads as "unchanged" (the chart's card sends only level and side).
  const body = { target_price, direction }
  if (expires_at !== undefined) body.expires_at = expires_at
  if (repeat !== undefined) body.repeat = !!repeat
  // Alerts v2 (2026-12-28): the member's note and the alert template; '' / null clears either.
  if (note !== undefined) body.note = note || null
  if (template_id !== undefined) body.template_id = template_id || null
  let res
  try {
    res = await fetch(`/api/watchlist-alerts/${encodeURIComponent(alertId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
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

/**
 * Alerts v2 (2026-12-28): pause (kept, not checked) or resume a WAITING alert. Same answer shape as
 * `editPriceAlert`; the server refuses (409) one that already went off.
 */
export async function setPriceAlertPaused(alertId, paused) {
  let res
  try {
    res = await fetch(`/api/watchlist-alerts/${encodeURIComponent(alertId)}/pause`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paused: !!paused }),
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
    dropFromLists(alertId)
    revalidateAllAlerts()
    return !!res?.ok
  } catch { return false }
}
