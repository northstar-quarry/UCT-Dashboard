// app/src/lib/alertKinds.js
//
// ONE MODEL OF A PRICE ALERT'S OPTIONS FOR EVERY SURFACE (Lane R1, 2026-12-22): the phone's alert sheet, the desktop
// chart's alert card (`pages/charts/AlertSpotlightCard.jsx`), the Alerts widget and /alerts all read the kinds, the
// expiry choices and the words from here, so a member reads the same sentence on a phone and on the desktop.
//
// The server half is #5982 (`api/services/watchlist_alert_service.py`): `alert_type: "pct_move"` is "up / down N% on
// the day" from the session before's close, and ⛔ ITS `target_price` IS THE PERCENT, never a price. `expires_at`
// switches an alert off unfired; `repeat` = every time. Only a read that passes `include_moves=true` gets the move
// rows (`ALL_ALERTS_KEY`), so the older readers (the chart's alert lines, Terminal) never take a percent for a price.
//
// ⛔ Kept OUT of hooks/useWatchlistAlerts.js, which the always-loaded bell imports: nothing here may join first paint.
export { ALL_ALERTS_KEY } from '../hooks/useWatchlistAlerts'

export const PCT_MOVE = 'pct_move'

/** The two kinds a member creates by hand, in the phone sheet's words. */
export const KIND_CHOICES = [
  ['price', 'Price'],
  [PCT_MOVE, '% move today'],
]

export const EXPIRY_CHOICES = [
  ['never', 'Never expires'],
  ['today', 'Ends today'],
  ['week', 'Ends in 1 week'],
  ['month', 'Ends in 1 month'],
]

export const REPEAT_CHOICES = [
  ['once', 'Once'],
  ['every', 'Every time'],
]

/** The ISO instant an expiry choice means, from `now` (the end of today in the member's own day). null = never. */
export function expiryFor(choice, now = new Date()) {
  const d = new Date(now.getTime())
  if (choice === 'today') { d.setHours(23, 59, 59, 0); return d.toISOString() }
  if (choice === 'week') { d.setDate(d.getDate() + 7); return d.toISOString() }
  if (choice === 'month') { d.setMonth(d.getMonth() + 1); return d.toISOString() }
  return null
}

export const isMoveAlert = (a) => a?.alert_type === PCT_MOVE
/** An alert whose level belongs to a drawing: its line moves it, nothing else edits it (the server refuses too). */
export const followsLine = (a) => !!a?.drawing_id || a?.alert_type === 'trendline'

export const fmtPct = (v) => `${Number(v)}%`.replace(/\.0+%$/, '%')

export const fmtDay = (iso) => {
  const d = iso ? new Date(iso) : null
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : ''
}

/**
 * Where an alert stands: 'armed', 'fired' (it went off: `triggered_at`), or 'expired' (its expiry passed before it
 * went off). An armed row past its expiry is already expired: the server stops listing it as armed and its next
 * check switches it off (`expire_due`), so no surface shows it armed in between.
 */
export function alertState(a, now = new Date()) {
  if (!a) return null
  if (a.triggered_at) return 'fired'
  const exp = a.expires_at ? Date.parse(a.expires_at) : NaN
  if (Number.isFinite(exp) && exp <= now.getTime()) return 'expired'
  return a.is_active ? 'armed' : 'fired'
}

/** " · every time · until Dec 29", or '' (the phone sheet's row tags). */
export function optionTags(a) {
  return `${a?.repeat ? ' · every time' : ''}${a?.expires_at ? ` · until ${fmtDay(a.expires_at)}` : ''}`
}

/** "+5% on the day" / "−3% on the day" for a move alert. */
export const moveText = (a) => `${a?.direction === 'below' ? '−' : '+'}${fmtPct(a?.target_price)} on the day`

/** The body of a NEW alert with these options (POST /api/watchlist-alerts). Absent keys are the server's defaults. */
export function newAlertBody({ sym, kind = 'price', value, direction, repeat = false, expiry = 'never' }, now = new Date()) {
  const body = { sym, target_price: Number(value), direction }
  if (kind === PCT_MOVE) body.alert_type = PCT_MOVE
  if (repeat) body.repeat = true
  const exp = expiryFor(expiry, now)
  if (exp) body.expires_at = exp
  return body
}

/** A typed level is usable: a positive number, and for a move a percent above 0 (below 100 for a drop). */
export function levelOk(kind, value, direction) {
  const n = Number.parseFloat(value)
  if (!Number.isFinite(n) || n <= 0) return false
  if (kind !== PCT_MOVE) return true
  return direction === 'below' ? n < 100 : n <= 100
}
