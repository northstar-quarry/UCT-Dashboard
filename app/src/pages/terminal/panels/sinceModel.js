// SINCE, the pure half: what changed on the member's names between two market sessions.
//   GET /api/research/since?symbols=…&span=day|week|month
//     { from, to, rows: [{ symbol, company, move, changes: [{ group, tone, text }] }], absent: [] }
// The server writes each change (api/services/since_change.py); this file orders and counts them.
export const SINCE_URL = '/api/research/since'
export const SINCE_MAX = 200
export const SINCE_SPANS = Object.freeze([
  { id: 'day', word: 'DAY', label: 'Last session' },
  { id: 'week', word: 'WEEK', label: 'Past week' },
  { id: 'month', word: 'MONTH', label: 'Past month' },
])
export const SINCE_WORDS = Object.freeze(Object.fromEntries(SINCE_SPANS.map((s) => [s.word, s.id])))
export const SINCE_GROUPS = Object.freeze([
  { id: 'reports', label: 'Earnings' }, { id: 'price', label: 'Price' }, { id: 'strength', label: 'Strength' }, { id: 'ratings', label: 'Ratings' },
  { id: 'analysts', label: 'Analysts' }, { id: 'owners', label: 'Owners and dividends' }, { id: 'options', label: 'Options' },
])

export const sinceSpan = (v) => (SINCE_SPANS.some((s) => s.id === v) ? v : 'day')

export function sinceUrl(symbols, span) {
  const syms = [...new Set((symbols || []).map((s) => String(s || '').trim().toUpperCase()).filter(Boolean))].sort().slice(0, SINCE_MAX)
  return syms.length ? `${SINCE_URL}?symbols=${encodeURIComponent(syms.join(','))}&span=${sinceSpan(span)}` : null
}

/** `{ changed, quiet, absent, groups }`: stocks with something to tell (most first; a report leads), the names with nothing,
 *  the names the record does not hold, and how many stocks each group touches. `group` keeps one kind of change. */
export function readSince(body, group = null) {
  const rows = Array.isArray(body?.rows) ? body.rows : []
  const count = new Map()
  const changed = []
  const quiet = []
  for (const r of rows) {
    const all = Array.isArray(r?.changes) ? r.changes.filter((c) => c && c.text) : []
    for (const g of new Set(all.map((c) => c.group))) count.set(g, (count.get(g) || 0) + 1)
    if (!all.length) { quiet.push(r.symbol); continue }
    const list = group ? all.filter((c) => c.group === group) : all
    if (list.length) changed.push({ sym: r.symbol, company: r.company || null, move: typeof r.move === 'number' && Number.isFinite(r.move) ? r.move : null, changes: list, report: list.some((c) => c.group === 'reports' && /^Reported/.test(c.text)) })
  }
  changed.sort((a, b) => Number(b.report) - Number(a.report) || b.changes.length - a.changes.length || a.sym.localeCompare(b.sym))
  return {
    changed, quiet: quiet.sort(), absent: Array.isArray(body?.absent) ? body.absent : [],
    groups: SINCE_GROUPS.filter((g) => count.has(g.id)).map((g) => ({ ...g, n: count.get(g.id) })),
  }
}
