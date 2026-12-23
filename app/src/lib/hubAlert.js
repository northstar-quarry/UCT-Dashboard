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

/** How long an `auto` request with a level waits for a live price before the form opens anyway, with the level filled
 *  in and NO side chosen (the member picks one). Lane FU, 2026-12-23: it waited for ever, so a ticker whose price never
 *  arrived (a halted, delisted or unknown symbol, a dead quote feed) opened nothing. */
export const AUTO_WAIT_MS = 2500

// The hub sheet showing now: { sym, last, open } (its effect registers on every run and clears on cleanup). A door for
// the ticker it ALREADY shows re-opens nothing, so its effect never runs again: the door hands the request over here.
let watching = null
// The reader installed last (a request replaced by a newer one never opens anything).
let current = null

/** The hub sheet's reader for `pending` ({ sym, side, price } or null): take(sym, last, open) answers { price, side }
 *  once, for that ticker only (another ticker's request is left alone). An `auto` side with a level waits (null) until
 *  the live price `last` is known: above when the level is at or over it; after AUTO_WAIT_MS without one, the sheet's
 *  `open` gets the level with side '' (none chosen). The answer is also handed to `open` when one is given (the sheet
 *  passes it). take() with no ticker is the sheet going away. */
export function hubAlertReader(pending) {
  let giveUp = null
  const take = (sym, last, open) => {
    if (!sym) { watching = null; return null }
    watching = open ? { sym, last, open } : null
    const a = pending
    if (a?.sym !== sym) return null
    if (a.side === 'auto' && a.price && last == null) {
      giveUp ??= setTimeout(() => {
        if (current !== take || pending !== a) return
        pending = null
        if (watching?.sym === a.sym) watching.open({ price: a.price, side: '' })
      }, AUTO_WAIT_MS)
      return null
    }
    pending = null
    clearTimeout(giveUp)
    const got = { price: a.price, side: a.side !== 'auto' ? a.side : a.price && Number(a.price) < last ? 'below' : 'above' }
    open?.(got)
    return got
  }
  current = take
  return take
}

/** The hub door, after installing `take`: when the hub already shows `sym`, hand the request to it now. */
export function handToOpenHub(take, sym) {
  const w = watching
  if (!w || w.sym !== sym) return
  take(w.sym, w.last, w.open) // answers through w.open
}

/** The query string without the instruction ('' or '?a=1'). Pure. */
export function stripHubAlert(search) {
  const p = new URLSearchParams(String(search || ''))
  p.delete(HUB_ALERT_PARAM)
  const q = p.toString()
  return q ? `?${q}` : ''
}
