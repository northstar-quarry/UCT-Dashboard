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
import { etDate, etEndOfDay } from './presentation/marketTime'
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

/**
 * The ISO instant an expiry choice means, from `now`. null = never.
 *
 * ⛔ "Ends today" is the end of the MARKET's day, 11:59:59 PM ET (`marketTime.etEndOfDay`), never the phone's: a
 * member in California at 10 PM is already in tomorrow's market day, and one in London at 4 PM still has the US
 * session left. The server reads a bare 'YYYY-MM-DD' expiry the same way (`watchlist_alert_service.utc_iso`), and
 * the two are railed on one table (`presentation/__fixtures__/etEndOfDay.json`). A week and a month are counted
 * from now, in UTC fields, so no device zone moves them either.
 */
export function expiryFor(choice, now = new Date()) {
  if (choice === 'today') return etEndOfDay(now)?.toISOString() ?? null
  const d = new Date(now.getTime())
  if (choice === 'week') { d.setUTCDate(d.getUTCDate() + 7); return d.toISOString() }
  if (choice === 'month') { d.setUTCMonth(d.getUTCMonth() + 1); return d.toISOString() }
  return null
}

export const isMoveAlert = (a) => a?.alert_type === PCT_MOVE
/** An alert whose level belongs to a drawing: its line moves it, nothing else edits it (the server refuses too). */
export const followsLine = (a) => !!a?.drawing_id || a?.alert_type === 'trendline'

export const fmtPct = (v) => `${Number(v)}%`.replace(/\.0+%$/, '%')

/** "Dec 22", the day in the market's calendar (ET), never the phone's zone (lib/presentation/marketTime). */
export const fmtDay = (iso) => etDate(iso)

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

/** A note is one short line the member reads in the alert (the server's NOTE_MAX). */
export const NOTE_MAX = 200

/** "+5% on the day" / "−3% on the day" for a move alert. */
export const moveText = (a) => `${a?.direction === 'below' ? '−' : '+'}${fmtPct(a?.target_price)} on the day`

/** The body of a NEW alert with these options (POST /api/watchlist-alerts). Absent keys are the server's defaults. */
export function newAlertBody({ sym, kind = 'price', value, direction, repeat = false, expiry = 'never', note = '', templateId = null }, now = new Date()) {
  const body = { sym, target_price: Number(value), direction }
  const n = String(note || '').replace(/\s+/g, ' ').trim()
  if (n) body.note = n.slice(0, NOTE_MAX)
  if (templateId) body.template_id = templateId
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

/**
 * Lane R1 #2: the expiry a Renew offers, read off how long the alert ran before (`created_at` to `expires_at`):
 * about a day = "Ends today", about a week = "Ends in 1 week", longer = "Ends in 1 month". "Ends today" with under an
 * hour of today left would expire at once, so it is the end of tomorrow then.
 */
export function renewExpiry(a, now = new Date()) {
  const ran = Date.parse(a?.expires_at || '') - Date.parse(a?.created_at || '')
  const choice = !Number.isFinite(ran) || ran <= 36 * 3600e3 ? 'today' : ran <= 10 * 86400e3 ? 'week' : 'month'
  let iso = expiryFor(choice, now)
  if (choice === 'today' && Date.parse(iso) - now.getTime() < 3600e3) {
    iso = expiryFor('today', new Date(Date.parse(iso) + 1000))   // the next ET day's end
  }
  return { choice, iso }
}

/** The body that renews an expired alert: the same symbol, kind, level, side and once / every time, a fresh expiry. */
export function renewBody(a, now = new Date()) {
  const body = newAlertBody({
    sym: String(a.sym || '').toUpperCase(), kind: isMoveAlert(a) ? PCT_MOVE : 'price', value: a.target_price,
    direction: a.direction === 'below' ? 'below' : 'above', repeat: !!a.repeat,
  }, now)
  body.expires_at = renewExpiry(a, now).iso
  return body
}

/** "Expired Dec 22 before it went off" style date: the day it ended. */
export const expiredOn = (a) => fmtDay(a?.expires_at)
