// How an option contract reads: "AAA Nov 20 '26 $90 Put", never the OCC code "AAA261120P00090000" (audit 2026-10-08,
// OSCR, point 20). Built from the row's own fields; a row missing any falls back to the code, never to a half-built label.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export const typeLabel = (t) => {
  const s = String(t || '').toLowerCase()
  return s === 'call' ? 'Call' : s === 'put' ? 'Put' : (t || '—')
}

/** "2027-02-19" as "Feb 19 '27", or null for anything else. */
export function expiryLabel(expiration) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(expiration || ''))
  const mon = m && MONTHS[Number(m[2]) - 1]
  return mon ? `${mon} ${Number(m[3])} '${m[1].slice(2)}` : null
}

/** 90 as "$90", 12.5 as "$12.5", or null. */
export function strikeLabel(strike) {
  const k = strike == null || strike === '' ? NaN : Number(strike)
  if (!Number.isFinite(k)) return null
  return `$${Number.isInteger(k) ? String(k) : k.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')}`
}

export function contractLabel(r) {
  const raw = String(r?.contract || '').replace(/^O:/, '')
  const expiry = expiryLabel(r?.expiration), strike = strikeLabel(r?.strike)
  const type = String(r?.type || '').toLowerCase()
  if (!r?.underlying || !expiry || !strike || !['call', 'put'].includes(type)) return raw || '—'
  return `${r.underlying} ${expiry} ${strike} ${typeLabel(type)}`
}
