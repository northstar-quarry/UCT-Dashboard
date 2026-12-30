/**
 * Research return-context marker (Seam 12 fix, Journal / Trade Lifecycle
 * Convergence V1 Phase A). Clicking Full Research / Ask AI / Compare from
 * TradeDetailPage.jsx / TradeDrawer.jsx / PositionDetailPage.jsx navigates
 * away with no way back except browser Back. This is the ONE shared
 * build/parse pair both the writers (those three surfaces) and BOTH
 * readers use, so the format can never drift between them. The readers are
 * ResearchPage.jsx and ResearchComparePage.jsx (Seam 22 -- Compare was the
 * one writer destination that ignored the marker and still dead-ended).
 *
 * Deliberately NOT a full return-to-exact-state contract: `trade:{id}` is a share
 * trade's own page, `position:{symbol}` the stock's. An option trade has no page of
 * its own, it opens in a window over the trade log: `option:{id}` is the log with that
 * window open (TradeJournalTab reads `openTrade`). As `trade:` it led to "This trade
 * isn't available".
 */

export function buildResearchReturnParam(kind, ref) {
  if (!kind || ref == null || ref === '') return null
  return `${kind}:${ref}`
}

export function withResearchReturnParam(path, kind, ref) {
  const marker = buildResearchReturnParam(kind, ref)
  if (!marker) return path
  const sep = path.includes('?') ? '&' : '?'
  return `${path}${sep}from=${encodeURIComponent(marker)}`
}

/** Returns { kind: 'trade'|'option'|'position', ref: string } or null. */
export function parseResearchReturnParam(value) {
  if (!value) return null
  const idx = value.indexOf(':')
  if (idx <= 0) return null
  const kind = value.slice(0, idx)
  const ref = value.slice(idx + 1)
  if (!ref) return null
  if (kind === 'trade' || kind === 'option') return { kind, ref }
  if (kind === 'position') return { kind, ref: ref.toUpperCase() }
  return null
}

export function researchReturnTarget(parsed) {
  if (!parsed) return null
  if (parsed.kind === 'trade') return `/journal-2-0/trade/${encodeURIComponent(parsed.ref)}`
  if (parsed.kind === 'option') return `/journal?j2tab=journal&openTrade=${encodeURIComponent(parsed.ref)}`
  if (parsed.kind === 'position') return `/journal-2-0/position/${encodeURIComponent(parsed.ref)}`
  return null
}

export function researchReturnLabel(parsed) {
  if (!parsed) return null
  if (parsed.kind === 'trade' || parsed.kind === 'option') return 'Back to Trade'
  if (parsed.kind === 'position') return `Back to ${parsed.ref} Position`
  return null
}
