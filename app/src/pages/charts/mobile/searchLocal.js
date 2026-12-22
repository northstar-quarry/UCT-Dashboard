// Phone symbol search: instant LOCAL matches (top-tier audit #9).
//
// The member's own symbols (recent picks, their watchlists and Flagged) and the Popular list are already on the phone,
// so a typed prefix finds them in the same frame, before /api/ticker-search answers (150 ms debounce plus a round trip).
// The server's answer then joins under them: the rows already on screen keep their places, the server only adds rows
// (and fills a local row's company name), so nothing a finger is about to tap jumps away.

/** Company names seen this session (server results, the Popular list), so a local row can carry one. */
const _names = new Map()
const NAMES_CAP = 2000

export function rememberNames(rows) {
  for (const r of rows || []) {
    const t = r && typeof r.ticker === 'string' ? r.ticker.toUpperCase() : null
    if (!t || !r.name) continue
    if (_names.size >= NAMES_CAP && !_names.has(t)) _names.delete(_names.keys().next().value)
    _names.set(t, r.name)
  }
}
export const knownName = (t) => _names.get(String(t || '').toUpperCase()) || null
export function __resetNamesForTests() { _names.clear() }

const LOCAL_CAP = 8
// Symbols that are not quotes a member searches for by prefix (a theme index, an economic series).
const NOT_LOCAL = /^(\$IDX:|ECON:)/

/**
 * The member's own symbols that match `q`, best first: the exact symbol, then symbols that START with what was typed
 * (recents in recency order, then their lists', then Popular), then a company name with a word starting with it.
 * `recents`: string[] newest first. `held`: Iterable<string> (watchlists + Flagged). `popular`: [{ticker, name}].
 * Each row is `{ ticker, name, local: 'recent' | 'list' | 'popular' }`.
 */
export function localMatches(q, { recents = [], held = [], popular = [] } = {}) {
  const qu = String(q || '').trim().toUpperCase()
  if (!qu) return []
  const seen = new Set()
  const cands = []
  const add = (ticker, name, local) => {
    const t = String(ticker || '').toUpperCase()
    if (!t || seen.has(t) || NOT_LOCAL.test(t)) return
    seen.add(t)
    cands.push({ ticker: t, name: name || knownName(t), local })
  }
  for (const t of recents) add(t, null, 'recent')
  for (const t of [...held].map((s) => String(s).toUpperCase()).sort()) add(t, null, 'list')
  for (const r of popular) add(r.ticker, r.name, 'popular')

  const rank = (c) => {
    if (c.ticker === qu) return 0
    if (c.ticker.startsWith(qu)) return 1
    if (qu.length >= 2 && c.name && String(c.name).toUpperCase().split(/[\s.,&()-]+/).some((w) => w.startsWith(qu))) return 2
    return -1
  }
  const scored = []
  cands.forEach((c, i) => { const r = rank(c); if (r >= 0) scored.push([r, i, c]) })
  scored.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  return scored.slice(0, LOCAL_CAP).map((s) => s[2])
}

/**
 * The rows to show for `q`: the exact symbol first (the server's row when it has one), then the local matches in
 * their order, then the server's other rows. A server row for a ticker already shown only lends it its name and
 * identity fields. `server` rows that no longer match `q` (the answer to an earlier keystroke) are left out.
 * `stillMatches(row, q)` decides that; the caller passes the search model's own matcher.
 */
export function mergeResults(q, local, server, stillMatches) {
  const qu = String(q || '').trim().toUpperCase()
  const live = (server || []).filter((r) => r && r.ticker && (!stillMatches || stillMatches(r, qu)))
  const byTicker = new Map(live.map((r) => [String(r.ticker).toUpperCase(), r]))
  const out = []
  const shown = new Set()
  const push = (r) => {
    const t = String(r.ticker).toUpperCase()
    if (shown.has(t)) return
    shown.add(t)
    const s = byTicker.get(t)
    out.push(s && r !== s ? { ...s, local: r.local } : r)
  }
  const exact = byTicker.get(qu) || (local || []).find((r) => r.ticker === qu)
  if (exact) push(exact)
  for (const r of local || []) push(r)
  for (const r of live) push(r)
  return out
}
