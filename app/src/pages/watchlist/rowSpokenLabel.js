// What VoiceOver / TalkBack reads for one watchlist row (top-tier audit #14): the row is read as ONE element,
// "NVDA, 181.20, up 2.30 percent", instead of a bare ticker followed by each cell read on its own.
// ⭐ The SAME words as a Today quote row (`quoteLabel` in pages/today/Today.jsx): a member hears one phrasing for a
// quote wherever it is. rowSpokenLabel.test.js runs both on the same quotes, so the two cannot drift apart.
// Only what the row knows: a price or change that is not known yet is left out, never read as "0".

const fmtPrice = (p) => (p >= 1000 ? p.toLocaleString('en-US', { maximumFractionDigits: 0 }) : p.toFixed(2))

/**
 * @param {{sym: string, price?: number|null, changePct?: number|null, flagged?: boolean,
 *          isGroup?: boolean, expanded?: boolean, stale?: boolean}} row
 * @returns {string}
 */
export function rowSpokenLabel({ sym, price = null, changePct = null, flagged = false,
  isGroup = false, expanded = false, stale = false } = {}) {
  const s = String(sym || '')
  if (isGroup) return `${s}, group, ${expanded ? 'expanded' : 'collapsed'}`
  const parts = [s]
  const p = Number(price)
  const hasPrice = price != null && Number.isFinite(p) && p > 0
  if (hasPrice) parts.push(fmtPrice(p))
  const c = Number(changePct)
  if (changePct != null && Number.isFinite(c)) {
    parts.push(c === 0 ? 'unchanged' : `${c > 0 ? 'up' : 'down'} ${Math.abs(c).toFixed(2)} percent`)
  }
  if (stale && hasPrice) parts.push('delayed')
  if (flagged) parts.push('flagged')
  return parts.join(', ')
}
