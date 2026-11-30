// ── H15 "EVERYWHERE": A MEMBER'S SAVED INDICATOR, ASKED ABOUT IN THE COMPASS — `definition.showValue` ─────────────────
//
// "What does my Tight Pullback say on NVDA?" is answered with that indicator's value on NVDA's newest CLOSED daily bar,
// on any page, with its proof words (the verdict and the point-in-time badge).
//
// ⛔ ONE ENGINE. Nothing here computes a value. The cells are G11's (`POST /api/user-definitions/columns`, computed on
// the server lane H8's re-check and the alerts use: `indicator_columns.user_columns` → `definition_recheck`), the
// outputs asked are the ones the server's own column catalog names for that indicator (`/columns/catalog`, never a
// second rule here for which outputs are columns), and the proof words are G10's (`proofBadges.proofOf`, `PIT_TEXT`).
//
// ⛔ NEVER A WRONG NUMBER. Each output is a value, a Yes / No, or the server's refusal BY NAME (its word and its
// sentence: late data, no bars, no value on the newest closed bar, another symbol, not computable…). A question this
// module cannot route to exactly one of the member's saved indicators is refused by name (`REFUSALS`) and nothing is
// read: an unknown name, two indicators the words could mean, a word that is not a ticker.
//
// ⛔ PRIVATE. Every read is the member's own session's (`/api/user-definitions` is keyed by the session's id); another
// member's indicator can never be named, read or computed here.

import { registerCapability } from '../capabilities'
import { readMemberDefinitionRows } from '../../hooks/useUserDefinitions'
import { indicatorColumnsFetcher, INDICATOR_COLUMNS_URL, INDICATOR_CATALOG_URL } from '../../hooks/useIndicatorColumns'
import { cellView } from '../../pages/watchlist/indicatorColumns'
import { listUserDefinitions, getDefinition } from '../../components/chart/engine/nativeRegistry'

export const CAPABILITY = 'definition.showValue'
const TICKER = /^[A-Z][A-Z0-9.-]{0,9}$/
const quote = (s) => `“${s}”`

/** Every refusal this module writes itself, by name. A cell's own refusal is the server's, verbatim. */
export const REFUSALS = Object.freeze({
  noSymbol: (w) => `${w ? `${quote(w)} is not a ticker` : 'No ticker was named'}, so no indicator value is stated. Ask again with the ticker, e.g. “what does my Tight Pullback say on NVDA?”.`,
  noIndicator: () => 'Which of your saved indicators? Name it, e.g. “what does my Tight Pullback say on NVDA?”.',
  notFound: (w) => `You have no saved indicator called ${quote(w)}, so no value is stated.`,
  ambiguous: (w, names) => `More than one of your saved indicators matches ${quote(w)} (${names.join(', ')}); say which one. No value is stated.`,
  paid: () => 'Your saved indicators are part of the paid plan, so no value is stated.',
  unreadable: (status) => `I couldn't read your saved indicators (${status ? `the server answered ${status}` : 'the server could not be reached'}), so no value is stated.`,
  noOutputs: (name) => `${quote(name)} has no output that can be read as a value, so no value is stated.`,
})

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9%]+/g, ' ').trim()

/** The member's words → one of their indicators. `rows`: `[{def_id, name, shortName}]`. Pure.
 *  Exact name / short name / id first; else every word inside a name. Two candidates → `ambiguous`, never a pick. */
export function resolveIndicator(words, rows) {
  const q = norm(words)
  if (!q) return { ok: false, reason: 'noIndicator' }
  const list = (Array.isArray(rows) ? rows : []).filter((r) => r && r.def_id)
  const exact = list.filter((r) => r.def_id === String(words).trim() || norm(r.name) === q || (r.shortName && norm(r.shortName) === q))
  const pick = exact.length ? exact : list.filter((r) => {
    const hay = ` ${norm(r.name)} ${norm(r.shortName)} `
    return q.split(' ').every((w) => hay.includes(` ${w} `) || hay.includes(` ${w}`))
  })
  if (pick.length === 1) return { ok: true, row: pick[0] }
  if (pick.length > 1) return { ok: false, reason: 'ambiguous', names: pick.map((r) => r.name) }
  return { ok: false, reason: 'notFound' }
}

const nameRow = (defId, def) => {
  const meta = (def && def.meta) || {}
  return { def_id: defId, name: String(meta.name || meta.shortName || defId), shortName: meta.shortName ? String(meta.shortName) : null }
}

/** The fast path's names: the member's installed indicators (a chart page) and the last list this module read. */
let _lastRows = []
function knownRows() {
  let installed = []
  try { installed = listUserDefinitions().map((d) => nameRow(d.id, d)) } catch { installed = [] }
  return [...installed, ..._lastRows]
}

// "what does my Tight Pullback say on NVDA", "what's my TP reading for $amd?", "how does my RS line look on SMCI"
const ASK_RE = /^\s*(?:what|how)(?:'s|’s|\s+is|\s+does|\s+do)\s+my\s+(.+?)\s+(?:say(?:s|ing)?|read(?:s|ing)?|show(?:s|ing)?|look(?:s|ing)?(?:\s+like)?)\s+(?:on|for|at)\s+\$?([A-Za-z][A-Za-z0-9.-]{0,9})\s*[?.!]*\s*$/i

/** The member's sentence → `{indicator, symbol}`, or null. Pure. */
export function parseValueAsk(text) {
  const m = ASK_RE.exec(String(text || ''))
  if (!m) return null
  const indicator = m[1].replace(/\s+(?:indicator|study|formula)$/i, '').trim()
  return indicator ? { indicator, symbol: m[2].toUpperCase() } : null
}

/** Fast path: claimed ONLY when the words name exactly one indicator this tab already knows is the member's (any
 *  other sentence of the shape — "what does my journal say on NVDA" — goes to the planner, which may ask). */
export function fastMatch(text) {
  const p = parseValueAsk(text)
  if (!p) return null
  return resolveIndicator(p.indicator, knownRows()).ok ? p : null
}

// ─── the doors (the member's own reads; a test hands in an in-memory server) ──────────────────────────────────────
const defaultDeps = {
  readRows: readMemberDefinitionRows,
  async readCatalog() {
    try {
      const r = await fetch(INDICATOR_CATALOG_URL, { credentials: 'include' })
      if (!r.ok) return { ok: false, status: r.status }
      const body = await r.json()
      return { ok: true, columns: Array.isArray(body && body.columns) ? body.columns : [] }
    } catch { return { ok: false, status: null } }
  },
  readColumns: async (keys, sym) => (await indicatorColumnsFetcher([INDICATOR_COLUMNS_URL, keys.join(','), sym])).columns || {},
  async proofWords(def) {
    const { proofOf, pineIdentityOf, PIT_TEXT } = await import('../../components/chart/engine/proofBadges')
    const { tvVerdictFor, onTvVerdictChange } = await import('../../components/chart/engine/tvVerdictClient')
    let identity = null
    try { identity = pineIdentityOf(def) } catch { identity = null }
    let tv = identity ? tvVerdictFor(identity) : null
    if (tv && tv.state === 'checking') {
      // the served TradingView answer, if it lands soon; until then the verdict is the computed one (never a guess)
      await new Promise((resolve) => {
        const off = onTvVerdictChange(() => { off(); resolve() })
        setTimeout(() => { off(); resolve() }, 2500)
      })
      tv = tvVerdictFor(identity)
    }
    const p = proofOf(def, { tv })
    return { verdict: p.verdict.label, pointInTime: PIT_TEXT[p.pointInTime.state] }
  },
}
let deps = defaultDeps
export function setDefinitionValueDeps(d) { deps = d && typeof d === 'object' ? { ...defaultDeps, ...d } : defaultDeps }

/** The server's answer for one indicator on one symbol → the member's answer. Pure. */
export function answerFrom({ name, sym, outputs, columns, proof }) {
  const lines = [`Your ${quote(name)} on ${sym}, on the newest closed daily bar:`]
  const rows = []
  const one = outputs.length === 1
  for (const o of outputs) {
    const col = columns && columns[o.key]
    const cell = col ? (col.refused || (col.cells && col.cells[sym])) : null
    const v = cellView(cell)
    const label = one ? name : (o.label || o.key)
    const refused = !cell || cell.state !== 'value' && cell.state !== 'signal'
    lines.push(refused
      ? `• ${label}: ${v.t} — ${v.title}. No value is stated.`
      : `• ${label}: ${v.t} (${v.title.replace(/^On/, 'on')}).`)
    rows.push({ output: label, reads: v.t, bar: refused ? v.title : (cell.t || '') })
  }
  if (proof) lines.push(`Proof: ${proof.verdict} · ${proof.pointInTime}.`)
  return {
    text: lines.join('\n'),
    table: { columns: [{ key: 'output', label: 'Output' }, { key: 'reads', label: sym }, { key: 'bar', label: 'Bar' }], rows },
  }
}

/** The capability's answer. */
export async function answerValue(args) {
  const words = String((args && args.indicator) || '').trim()
  const rawSym = String((args && args.symbol) || '').trim().replace(/^\$/, '')
  const sym = rawSym.toUpperCase()
  if (!words) return REFUSALS.noIndicator()
  if (!TICKER.test(sym)) return REFUSALS.noSymbol(rawSym)
  const list = await deps.readRows()
  if (!list || !list.ok) return list && list.status === 402 ? REFUSALS.paid() : REFUSALS.unreadable(list && list.status)
  const named = list.rows.filter((r) => r && r.def_id).map((r) => ({ ...nameRow(r.def_id, r.definition), definition: r.definition }))
  _lastRows = named.map(({ definition, ...rest }) => rest)
  const hit = resolveIndicator(words, named)
  if (!hit.ok) return hit.reason === 'ambiguous' ? REFUSALS.ambiguous(words, hit.names) : REFUSALS[hit.reason](words)
  const row = hit.row
  const cat = await deps.readCatalog()
  if (!cat || !cat.ok) return cat && cat.status === 402 ? REFUSALS.paid() : REFUSALS.unreadable(cat && cat.status)
  const prefix = `ind:${row.def_id}.`
  const outputs = cat.columns.filter((c) => c && typeof c.key === 'string' && c.key.startsWith(prefix))
  if (!outputs.length) return REFUSALS.noOutputs(row.name)
  const columns = await deps.readColumns(outputs.map((o) => o.key), sym)
  // the catalog labels a many-output indicator's columns `<short name>: <title>` (`indicator_columns._label_of`)
  const lead = `${row.shortName || row.name}: `
  const labelled = outputs.map((o) => {
    const label = String(o.label || '')
    return { key: o.key, label: (label.startsWith(lead) ? label.slice(lead.length) : label) || o.key }
  })
  let proof = null
  try { proof = await deps.proofWords(getDefinition(row.def_id) || row.definition) } catch { proof = null }
  return answerFrom({ name: row.name, sym, outputs: labelled, columns, proof })
}

let registered = false
export function registerDefinitionValueCapability() {
  if (registered) return
  registered = true
  registerCapability({
    name: CAPABILITY,
    surfaces: ['*'],
    target: 'market', query: true,
    summary: 'Answer what ONE of the member\'s OWN saved indicators reads on ONE stock, on its newest closed daily bar (a value, or Yes / No for a signal), with its proof (verdict, point in time). Read-only. '
      + 'Use this (disposition apply, research null) for "what does my Tight Pullback say on NVDA?", "what\'s my RS line reading for AMD?".',
    hints: 'target = the ref of the stockData entry; indicator = the member\'s name for their saved indicator, as they said it; symbol = the ticker, uppercase. Never for a built-in indicator\'s value or a chart\'s indicators.',
    args: { type: 'object', properties: { indicator: { type: 'string' }, symbol: { type: 'string' } }, required: ['indicator', 'symbol'], additionalProperties: false },
    fastWhole: true,
    fastCorrect: false,
    fast: ({ raw }) => fastMatch(raw),
    answer: (_snap, args) => answerValue(args),
  })
}
export const _resetForTest = () => { _lastRows = [] }
