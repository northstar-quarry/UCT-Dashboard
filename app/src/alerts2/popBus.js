// app/src/alerts2/popBus.js — Alerts v2: the doors into the app-wide alert surfaces.
//
// Window events, so any page (the workspace bell, the chart's right-click menu, Settings) opens them without
// importing the hosts, which mount once at the app root (AlertsV2Root).
export const POP_EVENT = 'uct:alert-pop'
export const QUICK_EVENT = 'uct:alert-quick'
export const SETTINGS_EVENT = 'uct:alert-settings'

/** Show the center alert for one alert: { title, sym, what, tone: 'up'|'down'|'', note, kind, href, id, sample, sound }. */
export function popAlert(alert) {
  window.dispatchEvent(new CustomEvent(POP_EVENT, { detail: alert }))
}
/** Open the quick alert popup: { sym, price, currentPrice, x, y, digits }. */
export function openQuickAlert(detail) {
  window.dispatchEvent(new CustomEvent(QUICK_EVENT, { detail }))
}
/** Open Alert settings at a section ('templates' | 'sounds' | 'popup' | 'quiet'). */
export function openAlertSettings(section = 'templates') {
  window.dispatchEvent(new CustomEvent(SETTINGS_EVENT, { detail: { section } }))
}

// The test alert: a rotating set of SAMPLE alerts (labelled as samples on the card; no real prices).
const SAMPLES = [
  { sym: 'NVDA', what: 'Crossed above 140.00', tone: 'up', kind: 'Price alert', note: 'Sample alert: breakout level from the base.', direction: 'above' },
  { sym: 'AAPL', what: 'Crossed below your trendline', tone: 'down', kind: 'Trendline alert', note: '', direction: 'below' },
  { sym: 'TSLA', what: 'RSI(14) crossed above 70', tone: 'up', kind: 'Indicator alert', note: '', direction: 'above' },
  { sym: 'SPY', what: 'Moved 1% in 30 minutes', tone: 'down', kind: 'Price alert', note: 'Sample alert.', direction: 'below' },
]
let n = 0
export function popSampleAlert() {
  const s = SAMPLES[n++ % SAMPLES.length]
  popAlert({ ...s, id: `sample-${Date.now()}-${n}`, sample: true, href: `/charts?sym=${s.sym}` })
}

/** A bell-feed row (GET /api/alerts) → the center alert's shape. */
export function popFromFeedRow(row) {
  const d = (row && row.data) || {}
  const sym = String(d.symbol || d.sym || '').toUpperCase()
  const dir = d.direction === 'above' ? 'above' : d.direction === 'below' ? 'below' : ''
  const strip = (t) => String(t || '').replace(/[*_`#>]/g, '').trim()
  const m = /[?&]alert=([^&#]+)/.exec(String(d.research_url || ''))
  // The server adds the member's note to the message ("… · from the base") for every channel; the center alert shows
  // it on its own line, so it is taken off the end of the sentence here.
  const note = strip(d.note)
  let what = strip(row.message) || strip(row.title)
  if (note && what.endsWith(` · ${note}`)) what = what.slice(0, -(note.length + 3))
  return {
    id: `feed-${row.id}`, feedId: row.id, alertId: m ? decodeURIComponent(m[1]) : null,
    sym, kind: row.type === 'price_alert' ? 'Price alert' : 'Alert',
    what, title: strip(row.title), templateId: d.template_id || null,
    tone: dir === 'above' ? 'up' : dir === 'below' ? 'down' : '', direction: dir,
    href: d.research_url || (sym ? `/charts?sym=${sym}` : null), note, sample: false,
  }
}

export const OPEN_BELL_EVENT = 'uct:alert-bell-open'
/** Open the workspace bell on a tab ('inbox' | 'active'): the Alerts widget's Triggered tab links to the Inbox. */
export function openBell(tab = 'inbox') {
  const detail = { tab, claimed: false }
  window.dispatchEvent(new CustomEvent(OPEN_BELL_EVENT, { detail }))
  return detail.claimed
}

export const CREATE_EVENT = 'uct:alert-create'
/** Open the Create alert window: { sym?, kind?: 'price'|'pct_move'|'indicator'|'trendline', price? }. */
export function openCreateAlert(detail = {}) {
  window.dispatchEvent(new CustomEvent(CREATE_EVENT, { detail }))
}
