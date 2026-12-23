// app/src/components/search/searchEmpty.js — what the search box shows before anything is typed (lane SR, 2026-12-23).
//
// Robinhood and TradingView open their search on the member's recent symbols with live quotes; ours opened on a line
// of text (top-tier audit round 3, "One search"). The rows: Recent (newest first), then the member's own lists
// (Flagged, then watchlists), then Popular, each symbol once, at most EMPTY_CAP in all.

export const EMPTY_CAP = 12
export const RECENT_CAP = 6
export const HELD_CAP = 5
export const EMPTY_GROUPS = Object.freeze({ recent: 'Recent', held: 'Your lists', popular: 'Popular' })

const NOT_SHOWN = /^(\$IDX:|ECON:)/

/** `{ticker, name, group}` rows. `nameOf(sym)` fills a name the Popular list does not carry. */
export function emptyStateRows({ recents = [], held = [], popular = [], nameOf = () => null } = {}) {
  const out = []
  const seen = new Set()
  const popName = new Map(popular.map((p) => [String(p.ticker).toUpperCase(), p.name]))
  const add = (sym, group, cap) => {
    const t = String(sym || '').toUpperCase()
    if (!t || seen.has(t) || NOT_SHOWN.test(t) || out.length >= EMPTY_CAP) return false
    if (cap != null && out.filter((r) => r.group === group).length >= cap) return false
    seen.add(t)
    out.push({ kind: 'ticker', ticker: t, name: popName.get(t) || nameOf(t) || null, group })
    return true
  }
  for (const s of recents) add(s, 'recent', RECENT_CAP)
  for (const s of held) add(s, 'held', HELD_CAP)
  for (const p of popular) add(p.ticker, 'popular', null)
  return out
}
