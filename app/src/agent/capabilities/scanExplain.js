// SC-3 screener.explain: ONE stock against ONE screen's conditions (gap G3 of the P4 scan inventory). "Why is ZQAA in
// my scan results", "why isn't it", "which conditions does it pass or fail", "how close is it to qualifying".
//
// ⭐ THE SERVER DECIDES (api/services/uct_agent/scan/explain.py, kind `screen.explain`): every verdict is the Screener
// engine's own predicate on that one row, the stock is "in the results" exactly when the screen's own plan holds it,
// and the margins are arithmetic on the values that same statement serves. This module only RENDERS those facts:
// rounded numbers, the Screener's own labels and condition words, nothing it did not receive. A condition the server
// could not decide is said as such; a blank is "no value", never 0.
//
// ⛔ LOCAL ONLY (ADR-005). `screen.explain` is MODEL-ISOLATED: a row's values are vendor values (bars, fundamentals,
// the earnings calendar) that study/policy.py AI_USE has not cleared for a model. So the capability is `localOnly`
// here AND named in the server's turn.LOCAL_ONLY_ACTIONS (the isolation rail, qa/modelIsolation.test.jsx, holds every
// capability of a module that reads an isolated kind to both): the member sees the card, the model sees none of it and
// is told so in the manifest (its reply is one short line with no figures).
//
// F-16: a screen naming a hidden rating is refused by its own name before anything is read (hiddenRefusal); the
// server refuses it again (spec.validate). Screen measures the Screener snapshot does not hold (a latest-session
// measure, `post`) are not server fields: they are listed as not checked here, never silently dropped.
//
// DARK: registered only while the server serves Agent scans AND lists `screen.explain` (UCT_AGENT_DATA_KINDS, fail
// closed; an isolated kind also needs UCT_AGENT_ISOLATED + its own UCT_AGENT_ISOLATED_KINDS entry, or every read is
// refused). No fast path and no word list: the model chooses it from the manifest; the screener routing group
// carries it (domain `screener`).
import { registerCapability } from '../capabilities'
import { readData } from '../marketdata/client'
import { currentTurnId } from '../trace'
import { serverServesData, serverServesScan, serverDataKinds } from '../agentClient'
import { registerNotEnabled } from './notEnabled'
import { ensureLast, loadSaved, hiddenRefusal } from './screener'
import { offeredStarters } from '../../pages/screener/focus/screenGroups'
import { matchName } from '../nl/match'

export const EXPLAIN_KIND = 'screen.explain'
export const CAPABILITY = 'screener.explain'
const TICKER = /^[A-Z0-9][A-Z0-9.-]{0,11}$/
const NO_TURN = "I couldn't check that: this needs the Agent's turn, which wasn't available."
const NO_LAST = "I haven't run a screen in this conversation yet, so there are no results to check a stock against. Run a screen, or name one of your saved screens."
const ASK_SYMBOL = 'Which stock should I check? Give its ticker.'

/** Served: Agent scans on AND the kind listed (fail closed). */
export function explainServed() {
  try { return serverServesScan() === true && (serverDataKinds() || []).includes(EXPLAIN_KIND) } catch { return false }
}

// ── numbers, in trader words ───────────────────────────────────────────────────────────────────────────────────────
const finite = (v) => typeof v === 'number' && Number.isFinite(v)
const trim = (s) => s.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')
const COMPACT = [[1e12, 'T'], [1e9, 'B'], [1e6, 'M']]
function compact(a) {
  for (const [at, suf] of COMPACT) if (a >= at) return `${trim((a / at).toFixed(2))}${suf}`
  return null
}
/** A number in the field's unit, rounded: "$8.50", "$5.04B", "3.2%", "1,250", "0.85". */
export function fmtNum(v, unit) {
  if (!finite(v)) return null
  const sign = v < 0 ? '-' : ''
  const a = Math.abs(v)
  if (unit === '$') return `${sign}$${compact(a) || (a >= 1000 ? Math.round(a).toLocaleString('en-US') : a.toFixed(2))}`
  if (unit === '%') return `${sign}${trim(a.toFixed(a >= 100 ? 0 : 2))}%`
  const c = compact(a)
  return `${sign}${c || (a >= 1000 ? Math.round(a).toLocaleString('en-US') : trim(a.toFixed(2)))}${unit && unit !== '$' && unit !== '%' && unit.length <= 3 ? unit : ''}`
}
/** A DIFFERENCE in the field's unit: percentage points for a % field. */
function fmtGap(v, unit) {
  if (!finite(v)) return null
  if (unit === '%') return `${trim(Math.abs(v).toFixed(2))} pts`
  return fmtNum(Math.abs(v), unit)
}
const COL_OPS = new Set(['gt_col', 'gte_col', 'lt_col', 'lte_col'])

function valueText(c) {
  if (c.kind === 'group' || c.kind === 'rank' || c.kind === 'scope') return '—'
  if (c.kept_unknown) return 'no known date'
  if (c.missing || c.value == null) return c.result === 'unknown' ? '—' : 'no value'
  if (typeof c.value === 'number') return fmtNum(c.value, c.unit)
  return String(c.value)
}
function marginText(c) {
  const m = c.margin
  if (!finite(m)) return '—'
  const g = fmtGap(m, c.unit)
  if (c.op === 'between') return m >= 0 ? `${g} inside the range` : `${g} outside the range`
  if (COL_OPS.has(c.op)) return m > 0 ? `ahead by ${g}` : m === 0 ? 'level with it' : `behind by ${g}`
  return m > 0 ? `clears by ${g}` : m === 0 ? 'exactly at the line' : `short by ${g}`
}
const RESULT = { pass: 'Pass', fail: 'Fail', unknown: 'Not checked' }
const resultText = (c) => (c.kept_unknown && c.result === 'pass' ? 'Pass (kept)' : RESULT[c.result] || 'Not checked')

/** One failing condition, as a sentence built from the computed facts only. */
function missLine(c, sym) {
  if (c.kind === 'group') return `${c.text} (your grouped conditions): not met.`
  if (c.kind === 'rank') return `${c.text}: ${sym} is missing at least one, so the rank leaves it out.`
  if (c.kind === 'scope') return `${c.text}: ${sym} is not in it.`
  if (c.missing || c.value == null) return `${c.text}: ${sym} has no value for it, so it can't pass.`
  const v = valueText(c)
  const other = COL_OPS.has(c.op) && c.other_value != null ? ` against ${c.other_label} ${fmtNum(c.other_value, c.unit) ?? c.other_value}` : ''
  return finite(c.margin) ? `${c.text}: ${sym} has ${v}${other}, ${marginText(c)}.` : `${c.text}: ${sym} has ${v}${other}.`
}

/** "2026-10-30T20:00:00Z" → "Oct 30, 2026" (the ET session day), or null. */
function closeDay(iso) {
  const d = new Date(iso)
  if (!iso || Number.isNaN(d.getTime())) return null
  return new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', year: 'numeric' }).format(d)
}
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/**
 * The member's answer from a `screen.explain` envelope (pure). `name` is the screen as the member knows it ("your last
 * screen", “ZQ Momentum”), `unchecked` the screen's conditions the server could not see (latest-session measures).
 * Fixed words for every no-data case; an envelope's notes are never echoed.
 */
export function explainAnswer(envl, { name = 'that screen', symbol = null, unchecked = [] } = {}) {
  if (!envl || !['ok', 'partial'].includes(envl.status) || !envl.data || typeof envl.data !== 'object') {
    const why = envl?.status === 'refused' ? "that request wasn't allowed for this question, so nothing was read" : "the Screener couldn't answer just now"
    return `I couldn't check ${symbol || 'that stock'} against ${name}: ${why}. Nothing is stated.`
  }
  const d = envl.data
  const sym = d.symbol || symbol || 'This stock'
  const conds = Array.isArray(d.conditions) ? d.conditions : []
  const top = conds.filter(c => (c.depth || 0) === 0)
  const total = top.length
  const lines = []
  if (d.verdict === 'not_in_screener') {
    lines.push(`UCT's Screener holds no row for ${sym}, so it can't be in the results of ${name}, and none of its conditions could be checked.`)
  } else if (d.verdict === 'left_out') {
    lines.push(`${sym} is left out of every screen: ${d.left_out === 'deal' ? 'it has a pending acquisition' : 'its price history stopped updating'}. So it is not in the results of ${name}.`)
  } else if (d.verdict === 'in') {
    // AUDIT K1: the server's 'in' is the Screener's own filters only. The run ALSO applies the latest-session measures
    // (`unchecked`) and keeps only its top N by rank (`top_n`, unless `top_n_checked`), neither of which was checked —
    // with either open, membership is unknown and never stated: ONE headline names every open part
    const rankOpen = finite(d.top_n) && d.top_n_checked !== true
    const open = [
      unchecked.length ? `${plural(unchecked.length, 'latest-session condition')} ${unchecked.length === 1 ? 'was' : 'were'} not checked` : null,
      rankOpen ? `whether it made the screen's top ${d.top_n} by rank wasn't checked` : null,
    ].filter(Boolean)
    if (open.length) lines.push(`${sym} passes every condition of ${name} that UCT could check (${plural(d.passed ?? total, 'condition')}), but ${open.join(', and ')}, so it isn't known whether the screen's results include ${sym}.`)
    else lines.push(`${sym} is in the results of ${name}: it passes all ${plural(d.passed ?? total, 'condition')}.`)
    if (rankOpen) lines.push(`Note: the screen also keeps only its top ${d.top_n} by rank; where ${sym} places in that rank was not checked.`)
  } else if (d.failed) {
    lines.push(`${sym} is not in the results of ${name}: it misses ${d.failed} of ${plural(total, 'condition')}.`)
    for (const c of top.filter(x => x.result === 'fail')) lines.push(missLine(c, sym))
  } else {
    // AUDIT K1 (B): out with nothing failed — the run drops it on a condition UCT couldn't confirm (no value, not kept):
    // never "misses 0" or "passes every condition"; the conditions are named
    const unsure = top.filter(c => c.result === 'unknown').map(c => c.text).filter(Boolean)
    lines.push(`${sym} is not in the results of ${name}: UCT couldn't confirm it against ${unsure.length ? unsure.join('; ') : "this screen's conditions"}.`)
  }
  const notChecked = (d.verdict === 'not_in_screener' ? 0 : top.filter(c => c.result === 'unknown').length) + unchecked.length
  if (notChecked) lines.push(`${plural(notChecked, 'condition')} of this screen couldn't be checked here${unchecked.length ? ` (${unchecked.join('; ')})` : ''}.`)
  const day = closeDay(envl.as_of)
  if (day) lines.push(`Values as of the ${day} close (nightly Screener snapshot).${envl.stale ? ' This snapshot is more than one session old.' : ''}`)
  const rows = conds.map(c => ({
    condition: `${(c.depth || 0) > 0 ? '· ' : ''}${c.text}`, value: valueText(c), result: resultText(c), margin: marginText(c),
  })).concat(unchecked.map(t => ({ condition: t, value: '—', result: 'Not checked here', margin: '—' })))
  return {
    text: lines.join('\n'),
    ...(rows.length && d.verdict !== 'not_in_screener' ? { table: { columns: [{ key: 'condition', label: 'Condition' }, { key: 'value', label: sym }, { key: 'result', label: 'Result' }, { key: 'margin', label: 'Margin' }], rows } } : {}),
  }
}

// ── which screen ───────────────────────────────────────────────────────────────────────────────────────────────────
const norm = (s) => String(s || '').toLowerCase().replace(/[“”"'`‘’]/g, '').replace(/\s+/g, ' ').trim()
const wire = (f) => { const o = { ...f }; delete o.label; delete o.pending; return o }
const criteria = (spec) => ({
  filters: (spec?.filters || []).map(wire),
  ...(spec?.sort ? { sort: spec.sort } : {}), ...(spec?.rank ? { rank: spec.rank } : {}), ...(spec?.logic ? { logic: spec.logic } : {}),
})
function findSaved(lib, screen) {
  const all = [...lib.saved, ...lib.starters]
  const key = String(screen).trim()
  const byId = all.find(x => String(x.id) === key)
  if (byId) return { s: byId }
  const exact = all.filter(x => norm(x.name) === norm(key) || norm(x.name) === norm(`${key} screen`))
  if (exact.length === 1) return { s: exact[0] }
  const f = exact.length ? { kind: 'none' } : matchName(key, all.map(x => x.name))
  const one = f.kind === 'fuzzy' || f.kind === 'exact' ? all.filter(x => x.name === f.name) : []
  if (one.length === 1) return { s: one[0] }
  const names = [...lib.saved, ...offeredStarters(lib.starters)].map(x => x.name)
  return { s: null, why: `I couldn't find a saved screen called “${key}”${names.length ? ` (your screens: ${names.slice(0, 12).join(', ')})` : ''}.` }
}

// a screen's latest-session measures (`post`), by their labels: the real run applies them after the Screener's own
// filters, and screen.explain never sees them
const uncheckedOf = (spec) => (Array.isArray(spec?.post) ? spec.post : []).map(f => f?.label || f?.key).filter(Boolean)

/** The screen to check: {params (without the symbol), name, unchecked} or {say}. */
async function screenFor(screen) {
  const last = screen == null || ['', 'last', 'lastscreen', 'last screen'].includes(norm(screen))
  if (last) {
    const l = await ensureLast()
    if (!l || !l.spec) return { say: NO_LAST }
    const hidden = hiddenRefusal(l.spec)
    if (hidden) return { say: `I didn't check it: ${hidden}.` }
    return { params: { spec: criteria(l.spec) }, name: l.name ? `“${l.name}”` : 'your last screen', unchecked: uncheckedOf(l.spec) }
  }
  let lib
  try { lib = await loadSaved() } catch { return { say: "I couldn't read your saved screens just now, so nothing was checked." } }
  const { s, why } = findSaved(lib, screen)
  if (!s) return { say: why }
  // AUDIT K1: a saved screen's `post` is carried (the saved spec is a free-form dict, so nothing proves it never holds one):
  // checked whole for F-16, named as not checked, never sent (criteria() has no post; the server never evaluates it)
  const spec = { filters: s.spec?.filters || [], post: Array.isArray(s.spec?.post) ? s.spec.post : [], sort: s.spec?.sort || null, rank: s.spec?.rank || null, logic: s.spec?.logic || null }
  const hidden = hiddenRefusal(spec)
  if (hidden) return { say: `I didn't check your screen “${s.name}”: ${hidden}.` }
  // the member's OWN screen by id (the server reads it among THEIR screens only); a starter by its spec
  const own = s.kind === 'yours' && /^\d+$/.test(String(s.id))
  return { params: own ? { saved_id: Number(s.id) } : { spec: criteria(spec) }, name: `“${s.name}”`, unchecked: uncheckedOf(spec) }
}

/** screener.explain: ONE isolated read, rendered for the member. */
export async function answerExplain(args) {
  const symbol = String(args?.symbol ?? '').trim().replace(/^\$/, '').toUpperCase()
  if (!TICKER.test(symbol)) return ASK_SYMBOL
  const which = await screenFor(args?.screen ?? null)
  if (which.say) return which.say
  const turnId = currentTurnId()
  if (!turnId) return NO_TURN
  const envl = await readData('screen.explain', { symbol, ...which.params }, { purpose: 'answer', turnId })
  return explainAnswer(envl, { name: which.name, symbol, unchecked: which.unchecked })
}

let unregister = null
let dormant = null
const ARGS = { type: 'object', properties: { symbol: { type: 'string' }, screen: { type: ['string', 'null'] } }, required: ['symbol', 'screen'], additionalProperties: false }
/** Idempotent; registers nothing unless the server serves Agent scans and lists `screen.explain`. While the gateway is on
 *  and the kind is NOT served, a dormant stand-in says plainly that it is not enabled (notEnabled.js, 2026-12-05 live). */
export function registerScanExplainCapability() {
  if (unregister) return false
  if (!explainServed()) {
    let on = false
    try { on = serverServesData() === true } catch { on = false }
    if (on && !dormant) {
      dormant = registerNotEnabled({
        name: 'screener.explain', target: 'screener', surfaces: ['*'], args: ARGS, absentAsNull: ['screen'],
        what: 'Checking why a stock is or isn’t in a screen’s results',
        when: '"why is X in / not in my results", "does X pass my screen", "how close is X to qualifying"',
      })
    }
    return false
  }
  if (dormant) { try { dormant() } catch { /* ignore */ } dormant = null }
  unregister = registerCapability({
    name: 'screener.explain',           // a LITERAL: the server's local-only mirror rail reads it
    target: 'screener', query: true, surfaces: ['*'],
    localOnly: true,                    // ⛔ shown to the member; the model never sees a value (turn.LOCAL_ONLY_ACTIONS)
    summary: 'Check ONE stock against a screen\'s conditions: why it is or isn\'t in the results, which conditions it passes or fails, '
      + 'and how far it is from each threshold. UCT computes it and shows the member; you see none of the values.',
    hints: 'target = the screener entry ref. symbol = the ticker. screen = null for the last screen run here (lastScreen), else an id from savedScreens. '
      + 'Use for "why is X in / not in my results", "does X pass my screen", "how close is X to qualifying". reply: one short line, no figures.',
    args: ARGS,
    absentAsNull: ['screen'],
    answer: (_snap, args) => answerExplain(args),
  })
  return true
}

export function _resetScanExplainForTest() {
  if (unregister) { try { unregister() } catch { /* ignore */ } }
  if (dormant) { try { dormant() } catch { /* ignore */ } }
  unregister = null; dormant = null
}
