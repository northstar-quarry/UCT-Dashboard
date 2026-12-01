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

/** The context sections with every study token redacted (strings) or dropped (array items equal to one). Pure. */
export function redactStudyContext(sections, host) {
  const tokens = studyTokens(host)
  if (!tokens.size) return sections
  const re = new RegExp(`(?<![A-Za-z0-9.-])(?:${[...tokens].sort((a, b) => b.length - a.length).map(esc).join('|')})(?![A-Za-z0-9-])`, 'g')
  const isTok = (v) => typeof v === 'string' && tokens.has(up(v))
  const walk = (v) => {
    if (typeof v === 'string') return v.replace(re, STUDY_MARK)
    if (Array.isArray(v)) return v.filter(x => !isTok(x)).map(walk)
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]))
    return v
  }
  return walk(sections)
}

/** Is anything tagged? (a test's mutation guard reads it) */
export const studyTagged = () => charts.size + entries.size + dates.size > 0
export function _resetStudyProvenanceForTest() { charts.clear(); entries.clear(); dates.clear() }
