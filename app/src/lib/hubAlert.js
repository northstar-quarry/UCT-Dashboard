// Lane SH (uct-ios bridge v13): "Set a price alert" from Siri or the Shortcuts app opens
// `/today?hub=NVDA&alert=<above|below|auto>[:<price>]` (uct-ios UCTAppLinks.priceAlert). The hub door
// (components/mobile/TickerHubUrlDoor.jsx, lazy) reads it here, hands it to the hub (hubAlertReader, installed in lib/hubLink.js) and
// strips it; the hub opens its alert form filled in. ⛔ Nothing creates the alert but the member pressing Set.
// Off first load: only the lazy door imports this module.

export const HUB_ALERT_PARAM = 'alert'
const SPEC_RE = /^(above|below|auto)(?::(\d{1,7}(?:\.\d{1,4})?))?$/
export const MAX_ALERT_PRICE = 1_000_000

/** { side: 'above' | 'below' | 'auto', price: '150' | '' } from a query string, or null. A price that is not one
 *  (zero, over the cap) is dropped, the form still opens. Pure. */
export function readHubAlert(search) {
  let v
  try { v = new URLSearchParams(String(search || '')).get(HUB_ALERT_PARAM) } catch { return null }
  const m = SPEC_RE.exec(String(v || '').trim().toLowerCase())
  if (!m) return null
  const p = m[2] ? Number(m[2]) : 0
  return { side: m[1], price: p > 0 && p <= MAX_ALERT_PRICE ? m[2] : '' }
}

/** The hub sheet's reader for `pending` ({ sym, side, price } or null): takeHubAlert(sym, last) answers { price, side }
 *  once, for that ticker only (another ticker's request is left alone). An `auto` side with a level waits (null) until
 *  the live price `last` is known: above when the level is at or over it. */
export function hubAlertReader(pending) {
  return (sym, last) => {
    const a = pending
    if (a?.sym !== sym || (a.side === 'auto' && a.price && last == null)) return null
    pending = null
    return { price: a.price, side: a.side !== 'auto' ? a.side : a.price && Number(a.price) < last ? 'below' : 'above' }
  }
}

/** The query string without the instruction ('' or '?a=1'). Pure. */
export function stripHubAlert(search) {
  const p = new URLSearchParams(String(search || ''))
  p.delete(HUB_ALERT_PARAM)
  const q = p.toString()
  return q ? `?${q}` : ''
}
