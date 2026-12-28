// app/src/alerts2/alertTemplates.js — Alerts v2: applying a template, and remembering which one an alert used.
//
// The server stores what it understands (level, side, once / every time, expiry: lib/alertKinds `newAlertBody`).
// A template's SOUND and "show the center alert" are this app's choices, so which template an alert was set with is
// kept on this device (`uct.alerts2.alertTemplate`, alert id → template id) and read when it goes off.
// ⚠️ Per device for now, like recorded sounds: a server column is the step before this ships.
import { newAlertBody } from '../lib/alertKinds'

const KEY = 'uct.alerts2.alertTemplate'

function readMap() {
  try { const v = JSON.parse(localStorage.getItem(KEY) || '{}'); return v && typeof v === 'object' ? v : {} } catch { return {} }
}
export function rememberTemplate(alertId, templateId) {
  if (!alertId || !templateId) return
  try {
    const m = readMap()
    m[alertId] = templateId
    const ids = Object.keys(m)
    if (ids.length > 500) for (const k of ids.slice(0, ids.length - 500)) delete m[k]   // bounded
    localStorage.setItem(KEY, JSON.stringify(m))
  } catch { /* storage full or off: the alert still goes off, with the default sound */ }
}
/** The template object an alert was set with, or null. */
export function templateOf(settings, alertId) {
  const id = readMap()[alertId]
  return (id && settings?.templates?.find((t) => t.id === id)) || null
}
export function templateById(settings, id) {
  return settings.templates.find((t) => t.id === id) || settings.templates.find((t) => t.id === settings.defaultTemplate) || settings.templates[0]
}

/** The POST /api/watchlist-alerts body for a price level with a template's options. */
export function bodyFor({ sym, price, direction }, template) {
  return newAlertBody({ sym, kind: 'price', value: price, direction, repeat: template?.fires === 'every', expiry: template?.expires || 'never' })
}

/** One line a member reads for what a template does. */
export function templateSummary(t, soundLabel) {
  const fires = t.fires === 'every' ? 'Every time' : 'Once'
  const exp = { never: 'never expires', today: 'ends today', week: 'ends in 1 week', month: 'ends in 1 month' }[t.expires] || 'never expires'
  const pop = t.popup === false ? 'bell only' : 'center alert + bell'
  return `${fires} · ${pop} · ${soundLabel} · ${exp}`
}
