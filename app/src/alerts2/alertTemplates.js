// app/src/alerts2/alertTemplates.js — Alerts v2: applying a template, and remembering which one an alert used.
//
// The server stores what it understands (level, side, once / every time, expiry: lib/alertKinds `newAlertBody`) and,
// since 2026-12-28, WHICH template the alert was set with (`template_id`), so its sound and "show the center alert"
// follow the member to every device. The template itself (name, sound, pop) lives in the member's alert settings.
// This device's old map (`uct.alerts2.alertTemplate`, alert id → template id) is read only for an alert set before
// the server kept it.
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
/** The template object an alert was set with, or null. `alert` is the row ({ id, template_id }) or just its id. */
export function templateOf(settings, alert) {
  const row = alert && typeof alert === 'object' ? alert : { id: alert }
  const id = row.template_id || (row.id ? readMap()[row.id] : null)
  return (id && settings?.templates?.find((t) => t.id === id)) || null
}
export function templateById(settings, id) {
  return settings.templates.find((t) => t.id === id) || settings.templates.find((t) => t.id === settings.defaultTemplate) || settings.templates[0]
}

/** The POST /api/watchlist-alerts body for a price level with a template's options. */
export function bodyFor({ sym, price, direction }, template) {
  return newAlertBody({ sym, kind: 'price', value: price, direction, repeat: template?.fires === 'every', expiry: template?.expires || 'never', templateId: template?.id || null })
}

/** One line a member reads for what a template does. */
export function templateSummary(t, soundLabel) {
  const fires = t.fires === 'every' ? 'Every time' : 'Once'
  const exp = { never: 'never expires', today: 'ends today', week: 'ends in 1 week', month: 'ends in 1 month' }[t.expires] || 'never expires'
  const pop = t.popup === false ? 'bell only' : 'center alert + bell'
  return `${fires} · ${pop} · ${soundLabel} · ${exp}`
}
