// What VoiceOver / TalkBack reads for one watchlist row (top-tier audit #14): the row is read as ONE element,
// "NVDA, NVIDIA, 181.20, up 2.3 percent", instead of a bare ticker followed by each cell read on its own.
// Only what the row knows: a price or change that is not known yet is left out, never read as "0".

const fmtPrice = (p) => (p >= 1 ? p.toFixed(2) : String(Number(p.toPrecision(4))))

/**
 * @param {{sym: string, name?: string|null, price?: number|null, changePct?: number|null, flagged?: boolean,
 *          isGroup?: boolean, expanded?: boolean, stale?: boolean}} row
 * @returns {string}
 */
export function rowSpokenLabel({ sym, name = null, price = null, changePct = null, flagged = false,
  isGroup = false, expanded = false, stale = false } = {}) {
  const s = String(sym || '')
  if (isGroup) return `${s}, group, ${expanded ? 'expanded' : 'collapsed'}`
  const parts = [s]
  const n = typeof name === 'string' ? name.trim() : ''
  if (n && n.toUpperCase() !== s.toUpperCase()) parts.push(n)
  const p = Number(price)
  if (price != null && Number.isFinite(p) && p > 0) parts.push(fmtPrice(p))
  const c = Number(changePct)
  if (changePct != null && Number.isFinite(c)) {
    const mag = Math.abs(c).toFixed(Math.abs(c) >= 10 ? 1 : 2).replace(/\.?0+$/, '')
    parts.push(c > 0 && mag !== '0' ? `up ${mag} percent` : c < 0 && mag !== '0' ? `down ${mag} percent` : 'unchanged')
  }
  if (stale && price != null && Number.isFinite(p) && p > 0) parts.push('price delayed')
  if (flagged) parts.push('flagged')
  return parts.join(', ')
}
