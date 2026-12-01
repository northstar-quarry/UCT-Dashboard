// Research-to-execution, AUDIT-1 Q1 (12-01, BLOCKING for arming): what a STUDY result put on the member's board stays
// LOCAL-ONLY to the model.
//
// study.run is model-isolated (ADR-005). A chart or a watchlist entry made FROM its result (compose: a reference to a kept
// study result, capabilities/studyResults.js) carries that result's values — its symbols and its dates — so it is TAGGED
// here, "from study <alias>", when the write lands (useAgent → noteStudyWrites). Every model-bound context is built by
// capabilities.buildContext, which passes its sections through redactStudyContext: a tagged chart's symbol, a tagged list
// entry's symbol and the dates the study gave are replaced by STUDY_MARK (strings) or dropped (lists of tickers). The
// member's own screen is untouched; the applied record row is LOCAL (outcomeData.local, the server's history door).
//
// Conservative by construction: a token is redacted wherever it appears in model-bound context while its tag stands, so a
// non-study chart that happens to show the SAME symbol is hidden too (never the other way round). Memory only (a reload
// clears the tags with the charts' own session state). No imports: capabilities.js reads it.

export const STUDY_MARK = '(from a study result)'
const TICKER = /^[A-Z][A-Z0-9.-]{0,9}$/
const DAY = /^\d{4}-\d{2}-\d{2}$/

const charts = new Map()          // widget id → { symbol, alias }
const entries = new Map()         // `${listId}|${symbol}` → alias
const dates = new Map()           // ISO day → alias

const up = (s) => (typeof s === 'string' ? s.trim().toUpperCase() : '')

/** What a study-fed write used: [{alias, items}] (compose.resolveRefs `provenance`) → the symbols and dates it carried. */
export function provenanceValues(prov) {
  const symbols = new Set()
  const days = new Set()
  for (const p of prov || []) {
    for (const it of p?.items || []) {
      const s = up(typeof it === 'string' ? it : it?.symbol)
      if (TICKER.test(s)) symbols.add(s)
      const d = typeof it === 'object' && it ? it.date : null
      if (typeof d === 'string' && DAY.test(d)) days.add(d)
    }
  }
  return { symbols, days }
}

const chartIds = (host) => { try { return new Set((host?.charts?.list?.() || []).map(c => String(c.ref))) } catch { return new Set() } }

/** Before a study-fed commit: the chart ids on the board (a write after it is told apart from what was there). */
export function studyBoardBefore(host) { return { charts: chartIds(host) } }

/**
 * After a study-fed commit landed: TAG what it wrote. New charts showing a symbol the study gave (or any new chart of a
 * dated write), the watchlist entries its study-fed watchlist.add ops added, and the dates it used.
 */
export function noteStudyWrites(host, before, ops, prov) {
  if (!before || !prov?.length) return
  const { symbols, days } = provenanceValues(prov)
  const alias = String(prov[0]?.alias || 'study')
  for (const d of days) dates.set(d, alias)
  let list = []
  try { list = host?.charts?.list?.() || [] } catch { list = [] }
  for (const c of list) {
    const id = String(c.ref)
    if (before.charts.has(id)) continue
    const s = up(c.symbol)
    if (symbols.has(s) || days.size) charts.set(id, { symbol: s, alias })
  }
  for (const op of ops || []) {
    if (!op?.provenance || op.action !== 'watchlist.add' || !Array.isArray(op.args?.symbols)) continue
    for (const s of op.args.symbols.map(up)) if (symbols.has(s)) entries.set(`${op.target}|${s}`, alias)
  }
}

/** The values to keep out of a model-bound context right now: tagged charts still showing their tagged symbol, tagged
 *  list entries, and the study dates. */
export function studyTokens(host) {
  const out = new Set()
  if (!charts.size && !entries.size && !dates.size) return out
  let list = []
  try { list = host?.charts?.list?.() || [] } catch { list = [] }
  for (const c of list) {
    const t = charts.get(String(c.ref))
    if (t && up(c.symbol) === t.symbol) out.add(t.symbol)
  }
  for (const k of entries.keys()) out.add(k.slice(k.lastIndexOf('|') + 1))
  for (const d of dates.keys()) out.add(d)
  return out
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const DAY_MS = 86400000
const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/
const dayMs = (iso) => { const m = ISO_DAY.exec(iso); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : null }

/**
 * Every TEXT form a context builder emits for a study day (AUDIT-1 R-b): the ISO day (also as the head of an ISO date-time,
 * "2004-05-10T00:00:00.000Z" — Date#toISOString), its epoch seconds and epoch milliseconds written out, and the words
 * dateWords.dayWord / Intl write ("Mon, May 10, 2004", "May 10, 2004", and the same-year "Mon, May 10" / "May 10").
 */
export function dateTextForms(iso) {
  const ms = dayMs(iso)
  if (ms == null) return []
  const d = new Date(ms)
  const f = (o) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...o }).format(d)
  return [iso, String(ms), String(ms / 1000),
    f({ weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }), f({ month: 'short', day: 'numeric', year: 'numeric' }),
    f({ weekday: 'short', month: 'short', day: 'numeric' }), f({ month: 'short', day: 'numeric' }), f({ month: 'long', day: 'numeric', year: 'numeric' })]
}

/** The context sections with every study value redacted. Pure. Applied alike to VALUES and to object KEYS (R-a):
 *  a string has each token replaced by STUDY_MARK; a NUMBER that is an epoch second or millisecond inside a study day is
 *  replaced by STUDY_MARK; an array item that IS a token is dropped; an object entry whose KEY holds a token is dropped. */
export function redactStudyContext(sections, host) {
  const tokens = studyTokens(host)
  if (!tokens.size) return sections
  const days = [...tokens].map(dayMs).filter(ms => ms != null)
  const words = [...tokens].flatMap(t => (dayMs(t) != null ? dateTextForms(t) : [t]))
  const iso = new Set([...tokens].filter(t => dayMs(t) != null))
  const alt = [...new Set(words)].sort((x, y) => y.length - x.length)
    .map(w => (iso.has(w) ? `${esc(w)}(?:T[0-9:.]+(?:Z|[+-]\\d{2}:?\\d{2})?)?` : esc(w))).join('|')
  const re = new RegExp(`(?<![A-Za-z0-9.-])(?:${alt})(?![A-Za-z0-9-])`, 'g')
  const hits = (str) => { re.lastIndex = 0; const h = re.test(str); re.lastIndex = 0; return h }
  // an epoch second or millisecond anywhere inside a study day (a bar time is that day's UTC midnight, or later that day)
  const epoch = (n) => Number.isFinite(n) && days.some(ms => (n >= ms && n < ms + DAY_MS) || (n >= ms / 1000 && n < (ms + DAY_MS) / 1000))
  // an array ITEM that is nothing but a study value is dropped (a ticker list); a longer string keeps its words, redacted
  const isTok = (v) => (typeof v === 'string' && (tokens.has(up(v)) || (hits(v) && !v.replace(re, '').trim()))) || (typeof v === 'number' && epoch(v))
  // a KEY holding a study value anywhere drops its whole entry (a section keyed by a symbol or a date)
  const keyTok = (k) => tokens.has(up(k)) || hits(k)
  const walk = (v) => {
    if (typeof v === 'string') return v.replace(re, STUDY_MARK)
    if (typeof v === 'number') return epoch(v) ? STUDY_MARK : v
    if (v instanceof Date) return epoch(v.getTime()) ? STUDY_MARK : v
    if (Array.isArray(v)) return v.filter(x => !isTok(x)).map(walk)
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).filter(([k]) => !keyTok(k)).map(([k, x]) => [k, walk(x)]))
    return v
  }
  return walk(sections)
}

/** Is anything tagged? (a test's mutation guard reads it) */
export const studyTagged = () => charts.size + entries.size + dates.size > 0
export function _resetStudyProvenanceForTest() { charts.clear(); entries.clear(); dates.clear() }
