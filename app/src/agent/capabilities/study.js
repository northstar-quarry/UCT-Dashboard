// Research S4-3 (DRAFT; design C:/w/RESEARCH-S4-BROWSER-DESIGN.md): the two study capabilities.
//
//  • study.catalog — (registered by ./studyCatalog.js: a module that reads an isolated kind may register only local-only
//    capabilities, qa/modelIsolation.test.jsx) reads `catalog.describe` (NOT model-isolated: its data is the server door's value-free schema with
//    each field's model level). The model reads it to learn which datasets and fields exist, then plans a study. Not
//    localOnly: what it returns is the schema, never a value.
//  • study.run     — reads `study.run` (MODEL-ISOLATED, ADR-005): the member sees the answer (header, summary, tables);
//    the model never sees a value from it. It is localOnly here AND in the server's turn.LOCAL_ONLY_ACTIONS (the
//    isolation rail, qa/modelIsolation.test.jsx). It returns `studyRefs` — the `rs:` refs of the server's stored results,
//    value-free — which the executor records (S4-2) so the server's study.forward gives the model what its one door allows.
//
// Registered ONLY when /config says `study: true` (UCT_AGENT_STUDY=1 and this admin listed, S4-1) AND the server
// serves both kinds: for every other caller the manifest is byte for byte what it was. No fast path, no word list: the
// model chooses these through the catalog (planner v2's `history` domain tool lists them; the phrase freeze is unchanged).
import { registerCapability, registerDomainGate } from '../capabilities'
import * as agentClient from '../agentClient'
import { readData } from '../marketdata/client'
import { currentTurnId } from '../trace'
import { studyRefsOf } from '../studyRefs'
import { registerStudyCatalog } from './studyCatalog'
import { registerNotEnabled } from './notEnabled'
import { STUDY_FACTS_HELD } from '../present'

export const CATALOG_KIND = 'catalog.describe'
export const RUN_KIND = 'study.run'
const MAX_TABLE_ROWS = 50

export function studyServed() {
  if (!agentClient.serverServesData() || typeof agentClient.serverServesStudy !== 'function' || !agentClient.serverServesStudy()) return false
  const kinds = typeof agentClient.serverDataKinds === 'function' ? agentClient.serverDataKinds() : null
  return Array.isArray(kinds) && kinds.includes(CATALOG_KIND) && kinds.includes(RUN_KIND)
}

/**
 * The ARMED-ADMIN gate, read at REQUEST time (owner option B, 11-30): planner v1 appends the study capabilities after its
 * budgeted routing (capabilities.js withOutsideBudget) only while this is true: /config still says `study` (a listed
 * admin, S4-1) and both kinds are served. False on any error (a test's agentClient mock without these exports, too).
 */
export function studyArmed() {
  try { return studyServed() === true } catch { return false }
}

// the `study` domain's gate (capabilities.js registerDomainGate): study.* REGISTERED and armed. While it reads true, a
// capability's fixed decline words for a limitation that studies lift (`yields: { to: 'study' }`, e.g. history.afterEvent's
// breadth / earnings line) are never used, and discovery's planned historical topics count as delivered (2026-12-02 live:
// an armed admin's study question was declined as not available / planned)
registerDomainGate('study', () => registered && studyArmed())

const NO_TURN = "I couldn't run that: this needs the Agent's turn, which wasn't available."

/** The member's view of one shown table (present.page: {columns: [{key, type, unit, label, fmt}], rows, cells}). The
 *  server's label and formatted CELLS are what the member reads (study/display.py: one label source, rounded by measure
 *  type); an older answer without them shows its raw values under its keys. */
function tableOf(t) {
  if (!t || !Array.isArray(t.columns) || !Array.isArray(t.rows)) return null
  const all = t.columns.map((c, i) => [c, i]).filter(([c]) => c && typeof c.key === 'string')
  const cols = all.map(([c]) => ({ key: c.key, label: typeof c.label === 'string' && c.label ? c.label : c.key }))
  const cells = Array.isArray(t.cells) && t.cells.length === t.rows.length ? t.cells : null
  const rows = t.rows.slice(0, MAX_TABLE_ROWS).map((r, j) => Object.fromEntries(all.map(([c, i]) => [c.key, cells && typeof cells[j]?.[i] === 'string' ? cells[j][i] : (r?.[c.key] ?? null)])))
  return { columns: cols, rows }
}

const strs = (xs, n = 12) => (Array.isArray(xs) ? xs : []).filter(x => typeof x === 'string' && x).slice(0, n)

/** The research block (study/present.research: window, proxies, alignment rules of a multi-dataset study, an analog
 *  study's similarity criteria, a server-computed summary, an interpretation grounded in it, caveats) as a `study` view:
 *  shown at the top of the card, never under Details. Null when absent. */
function researchView(r, title) {
  if (!r || typeof r !== 'object') return null
  const s = r.summary && Array.isArray(r.summary.columns) && Array.isArray(r.summary.rows) ? r.summary : null
  const summary = s ? { columns: s.columns.filter(c => c && typeof c.key === 'string').map(c => ({ key: c.key, label: String(c.label || c.key) })), rows: s.rows } : null
  // EVERY fact goes on (present.js shows STUDY_MAX_FACTS of them and says how many more are under Details: never cut
  // silently), and the criteria lines the server moved to Details itself (criteria_details) go there
  const facts = [typeof r.window?.text === 'string' && r.window.text ? r.window.text : null, ...strs(r.proxies, STUDY_FACTS_HELD), ...strs(r.alignment, STUDY_FACTS_HELD), ...strs(r.criteria, STUDY_FACTS_HELD)].filter(Boolean)
  const moreFacts = strs(r.criteria_details, STUDY_FACTS_HELD)
  const view = { kind: 'study', ...(title ? { title } : {}), facts, ...(moreFacts.length ? { moreFacts } : {}), interpretation: strs(r.interpretation, 6), caveats: strs(r.caveats, 8), ...(summary ? { summary } : {}) }
  return view.facts.length || view.interpretation.length || summary ? view : null
}

/** The symbols a plan ACTUALLY reads, in plan order: every series reference's `key.symbol` and every step's `args.symbols`.
 *  The planner may stand an ETF in for an index ("the S&P 500" -> SPY, study/guide.py RULE), so the member's answer always
 *  names what was studied (2026-12-02 review F2). Value-free: tickers the model wrote, never a market value. */
export function symbolsStudied(plan) {
  const out = []
  // the server normalises a ticker (price_reads.normalize_symbol: trimmed, upper case), so "spy" is studied as SPY
  const add = (raw) => { const s = typeof raw === 'string' ? raw.trim().toUpperCase() : null; if (s && /^[A-Z][A-Z0-9.]{0,9}$/.test(s) && !out.includes(s)) out.push(s) }
  for (const n of Array.isArray(plan?.nodes) ? plan.nodes : []) {
    for (const ref of Object.values(n?.in && typeof n.in === 'object' ? n.in : {})) add(ref?.key?.symbol)
    for (const s of Array.isArray(n?.args?.symbols) ? n.args.symbols : []) add(s)
  }
  return out
}

/** study.run: ONE isolated read; the member's answer plus the value-free refs of the stored results. */
export async function answerStudy(args) {
  const turnId = currentTurnId()
  if (!turnId) return NO_TURN
  let plan = null
  try { plan = typeof args?.plan === 'string' && args.plan.length <= MAX_PLAN_TEXT ? JSON.parse(args.plan) : null } catch { plan = null }
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) return 'Which study? I need a study plan from the catalog.'
  const env = await readData('study.run', plan, { purpose: 'answer', turnId })
  if (!env || !['ok', 'partial'].includes(env.status) || !env.data || !env.data.answer) {
    const why = Array.isArray(env?.notes) && typeof env.notes[0] === 'string' ? env.notes[0] : "UCT couldn't run that study"
    return `${why}. No figure is stated.`
  }
  const a = env.data.answer
  // a study that ASKS (an ambiguous event anchor, a screen name): the question is the answer, and its choices are
  // offered as next messages. The server keeps the choices value-free (words, never a date or a price), because a
  // tapped choice is the member's own next message to the model.
  if (a.ask && typeof a.ask.text === 'string' && a.ask.text) {
    return { text: a.ask.text, next: strs(a.ask.candidates, 3), studyRefs: [] }
  }
  const studied = symbolsStudied(plan)
  // (the server's template lines are a LIST: present.summary; a string is kept for an older answer)
  const lines = [a.header, ...(studied.length ? [`Symbols studied: ${studied.join(', ')}.`] : []), ...(Array.isArray(a.text) ? a.text : [a.text]), ...(Array.isArray(a.notes) ? a.notes : [])].filter(x => typeof x === 'string' && x)
  const studyRefs = studyRefsOf((env.data.nodes || []).filter(n => n && n.status === 'ok').map(n => n?.handle?.ref))
  const table = tableOf((a.tables || [])[0])
  const present = researchView(a.research, studied.length ? `Study: ${studied.join(', ')}` : null)
  return { text: lines.join('\n') || 'Study done.', ...(table ? { table } : {}), ...(present ? { present } : {}), studyRefs }
}

//: the plan travels as JSON TEXT: the args schema stays closed and fully required (turn.schema_problems), and the server's
//: own plan.validate decides what a plan may be
const MAX_PLAN_TEXT = 8000

let registered = false
let unregister = []
let dormant = null
const RUN_ARGS = { type: 'object', properties: { plan: { type: 'string' } }, required: ['plan'], additionalProperties: false }
/** Idempotent; registers nothing unless /config says `study: true` and both kinds are served. For a caller /config DOES
 *  mark as a study admin (`study: true`) whose server does not serve both kinds, a dormant study.run stand-in says plainly
 *  that studies are not enabled (notEnabled.js, 2026-12-05 live); every other caller's manifest is exactly as before. */
export function registerStudyCapabilities() {
  if (registered) return false
  if (!studyServed()) {
    let admin = false
    try { admin = agentClient.serverServesData() === true && typeof agentClient.serverServesStudy === 'function' && agentClient.serverServesStudy() === true } catch { admin = false }
    if (admin && !dormant) {
      dormant = registerNotEnabled({
        name: 'study.run', target: 'market', surfaces: ['charts', 'terminal'], args: RUN_ARGS,
        what: 'Running a study over UCT’s historical data',
        when: 'a historical study no other capability answers (what followed an event since a year, conditions across UCT’s history)',
      })
    }
    return false
  }
  if (dormant) { try { dormant() } catch { /* ignore */ } dormant = null }
  registered = true
  unregister = [
    registerStudyCatalog(),
    registerCapability({
      name: 'study.run',                // a LITERAL: the server's local-only mirror rail reads it
      surfaces: ['charts', 'terminal'],
      target: 'market', query: true,
      localOnly: true,                  // ⛔ shown to the member; the model never sees a value (turn.LOCAL_ONLY_ACTIONS)
      summary: 'Run a STUDY over UCT data (a plan of steps from study.catalog: read a dataset, compute, filter, rank, compare). UCT shows the member the answer; you see only what UCT allows of it.',
      hints: 'target = the stockData ref. plan = the study plan as JSON TEXT: {"v": 1, "nodes": [{"id", "op", "in", "args"}], "show": {...}}, built from study.catalog fields only. reply: one short line, no figures.',
      args: RUN_ARGS,
      answer: (_snap, args) => answerStudy(args),
    }),
  ]
  return true
}

export function _unregisterStudyForTest() {
  for (const u of unregister) { try { u() } catch { /* ignore */ } }
  if (dormant) { try { dormant() } catch { /* ignore */ } }
  unregister = []; dormant = null
  registered = false
}
