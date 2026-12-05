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
import { registerCapability, registerDomainGate, SYMBOLS } from '../capabilities'
import * as agentClient from '../agentClient'
import { readData } from '../marketdata/client'
import { currentTurnId } from '../trace'
import { studyRefsOf } from '../studyRefs'
import { registerStudyCatalog } from './studyCatalog'
import { registerStudyResults, keepStudyResult, STUDY_ROWS, LAST, NAME } from './studyResults'
import { registerStudyCharts } from './studyCharts'
import { STUDY_FACTS_HELD } from '../present'

export const CATALOG_KIND = 'catalog.describe'
export const RUN_KIND = 'study.run'
//: ⛔ research-to-execution's OWN server gate (reviewer, 12-03): study results feed chart / list WRITES (study.openCharts, and
//: every {from: <study>} reference: widget.addCharts, watchlist.add, …) only while the server ALSO lists this name in
//: UCT_AGENT_DATA_KINDS (/api/agent/config data_kinds: the kind allowlist every server-gated capability is registered from).
//: Default OFF: an armed read-only study (catalog / run / explain) never arms a write by itself.
export const EXEC_KIND = 'study.openCharts'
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

/** Research-to-execution served: study served AND the server lists EXEC_KIND (its own, default-off gate). */
export function studyExecServed() {
  if (!studyServed()) return false
  const kinds = agentClient.serverDataKinds()
  return Array.isArray(kinds) && kinds.includes(EXEC_KIND)
}
/** The research-to-execution gate, read at REQUEST time (as studyArmed): false on any error. It gates study.openCharts'
 *  registration and the kept-result SOURCE FAMILY (studyResults.js: lookup, available, resolve, hasStudyResult). */
export function studyExecArmed() {
  try { return studyExecServed() === true } catch { return false }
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

/** The shown table as RAW values ({columns: [{key}], rows}), for the KEPT result a later write reads (its `symbol` /
 *  `date` identity keys: ./studyResults.js). Never the formatted cells: "Aug 24, 2015" is no date a chart can jump to. */
function rawTableOf(t) {
  if (!t || !Array.isArray(t.columns) || !Array.isArray(t.rows)) return null
  const keys = t.columns.filter(c => c && typeof c.key === 'string').map(c => c.key)
  return { columns: keys.map(key => ({ key })), rows: t.rows.slice(0, MAX_TABLE_ROWS).map(r => Object.fromEntries(keys.map(k => [k, r?.[k] ?? null]))) }
}

const strs =(xs, n = 12) => (Array.isArray(xs) ? xs : []).filter(x => typeof x === 'string' && x).slice(0, n)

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
  // research-to-execution: the member's result is KEPT in this tab under `as` (and as lastStudy) for later ops to
  // reference ({from, top}: ./studyResults.js); a study that failed is kept EMPTY, so a reference to it runs nothing
  const as = typeof args?.as === 'string' && NAME.test(args.as) ? args.as : null
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) { keepStudyResult(as, null); return 'Which study? I need a study plan from the catalog.' }
  const env = await readData('study.run', plan, { purpose: 'answer', turnId })
  if (!env || !['ok', 'partial'].includes(env.status) || !env.data || !env.data.answer) {
    keepStudyResult(as, null)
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
  // AUDIT-2 L3: the shown table's MODEL LEVEL (the server's exec.model_level, present.page `model`) and source lineage ride
  // with the kept rows — what a write made from them may do depends on it (studyResults: none → no saved list entry)
  const t0 = (a.tables || [])[0]
  keepStudyResult(as, rawTableOf(t0), plan, { level: t0?.model, lineage: t0?.lineage, refs: studyRefs })
  const table = tableOf((a.tables || [])[0])
  const present = researchView(a.research, studied.length ? `Study: ${studied.join(', ')}` : null)
  return { text: lines.join('\n') || 'Study done.', ...(table ? { table } : {}), ...(present ? { present } : {}), studyRefs }
}

//: the plan travels as JSON TEXT: the args schema stays closed and fully required (turn.schema_problems), and the server's
//: own plan.validate decides what a plan may be
const MAX_PLAN_TEXT = 8000

let registered = false
let execOn = false                      // the form registered: research-to-execution on (EXEC_KIND served) or off
let unregister = []
const RUN_HINTS = 'target = the stockData ref. plan = the study plan as JSON TEXT: {"v": 1, "nodes": [{"id", "op", "in", "args"}], "show": {...}}, built from study.catalog fields only. reply: one short line, no figures.'
/** study.run. Research-to-execution OFF: exactly the read-only form (no `as`, nothing kept to reference). ON: `as` names
 *  the kept result later ops reference ({from: <as>, top}), and the hints say what it feeds. */
function studyRunCapability(exec) {
  const base = {
    name: 'study.run',                  // a LITERAL: the server's local-only mirror rail reads it
    surfaces: ['charts', 'terminal'],
    target: 'market', query: true,
    localOnly: true,                    // ⛔ shown to the member; the model never sees a value (turn.LOCAL_ONLY_ACTIONS)
    summary: 'Run a STUDY over UCT data (a plan of steps from study.catalog: read a dataset, compute, filter, rank, compare). UCT shows the member the answer; you see only what UCT allows of it.',
    answer: (_snap, args) => answerStudy(args),
  }
  if (!exec) return { ...base, hints: RUN_HINTS, args: { type: 'object', properties: { plan: { type: 'string' } }, required: ['plan'], additionalProperties: false } }
  return {
    ...base,
    hints: RUN_HINTS + ' '
        + 'as = a short name (letters, digits, _ -) for this study’s result when a later op — in this request or a later one — uses it, else null. '
        + 'Its result then feeds: widget.addCharts / watchlist.add symbols = {"from": <as>, "top": N} (its symbols, in its order); '
        + `study.openCharts rows = {"from": <as>, "top": N} (a chart per row, at that row's date). "${LAST}" = the last study run here. `
        + 'You never see its values: never type a symbol or date from it — the reference carries them, and only what the result holds.',
    args: { type: 'object', properties: { plan: { type: 'string' }, as: { type: ['string', 'null'] } }, required: ['plan', 'as'], additionalProperties: false },
    absentAsNull: ['as'],
    // research-to-execution (compose.keptAnswers): ANSWERED when proposed; later ops reference what it kept by `as`
    keeps: [SYMBOLS, STUDY_ROWS],
  }
}

/** Registers nothing unless /config says `study: true` and both kinds are served. Idempotent per form: called again
 *  after a /config load whose EXEC_KIND differs, it re-registers study.* in the other form (openCharts in or out). */
export function registerStudyCapabilities() {
  if (!studyServed()) return false
  const exec = studyExecServed()
  if (registered && exec === execOn) return false
  unregisterStudy()
  registered = true
  execOn = exec
  unregister = [
    registerStudyCatalog(),
    registerCapability(studyRunCapability(exec)),
    // ⛔ the chart WRITE exists only while research-to-execution is served (EXEC_KIND); its `available` re-reads the gate
    ...(exec ? [registerStudyCharts(studyExecArmed)] : []),
    // the kept-result source family: registered always, answering NOTHING unless the research-to-execution gate is on
    registerStudyResults(studyExecArmed),
  ]
  return true
}

function unregisterStudy() {
  for (const u of unregister) { try { u() } catch { /* ignore */ } }
  unregister = []
  registered = false
  execOn = false
}
export function _unregisterStudyForTest() { unregisterStudy() }
