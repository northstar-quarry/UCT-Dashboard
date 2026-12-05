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
import { serverServesScan, serverDataKinds } from '../agentClient'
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
/** 1 → "1st", 22 → "22nd", 113 → "113th". */
export function ordinal(n) {
  const k = Math.abs(n) % 100
  const s = k >= 11 && k <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][k % 10] || 'th'
  return `${Number(n).toLocaleString('en-US')}${s}`
}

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
    lines.push(`${sym} is in the results of ${name}: it passes all ${plural(d.passed ?? total, 'condition')}.`)
    if (d.top_n_checked && finite(d.rank_place)) lines.push(`It ranks ${ordinal(d.rank_place)}${finite(d.rank_of) ? ` of ${d.rank_of.toLocaleString('en-US')}` : ''} by the screen's weighted rank${finite(d.top_n) ? `; the screen keeps its top ${d.top_n}` : ''}.`)
    else if (finite(d.top_n)) lines.push(`Note: the screen also keeps only its top ${d.top_n} by rank; where ${sym} places in that rank was not checked.`)
  } else if (d.outside_top_n) {
    // SC-4 Q4: every condition passes, and the engine's ranked order puts it past the top N the screen keeps
    const where = finite(d.rank_place) ? `ranks ${ordinal(d.rank_place)}${finite(d.rank_of) ? ` of ${d.rank_of.toLocaleString('en-US')}` : ''}` : `is not within the first ${(d.rank_scanned || 0).toLocaleString('en-US')} of its ranked order`
    lines.push(`${sym} is not in the results of ${name}: it passes all ${plural(d.passed ?? total, 'condition')}, but it ${where} by the screen's weighted rank, outside the top ${d.top_n} the screen keeps.`)
  } else {
    lines.push(`${sym} is not in the results of ${name}: it misses ${d.failed} of ${plural(total, 'condition')}.`)
    for (const c of top.filter(x => x.result === 'fail')) lines.push(missLine(c, sym))
    if (!d.failed && finite(d.top_n)) lines.push(`It passes every condition; the screen keeps only its top ${d.top_n} by rank, and where ${sym} places in it was not checked.`)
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

/** The screen to check: {params (without the symbol), name, unchecked} or {say}. */
async function screenFor(screen) {
  const last = screen == null || ['', 'last', 'lastscreen', 'last screen'].includes(norm(screen))
  if (last) {
    const l = await ensureLast()
    if (!l || !l.spec) return { say: NO_LAST }
    const hidden = hiddenRefusal(l.spec)
    if (hidden) return { say: `I didn't check it: ${hidden}.` }
    const unchecked = (l.spec.post || []).map(f => f.label || f.key).filter(Boolean)
    return { params: { spec: criteria(l.spec) }, name: l.name ? `“${l.name}”` : 'your last screen', unchecked }
  }
  let lib
  try { lib = await loadSaved() } catch { return { say: "I couldn't read your saved screens just now, so nothing was checked." } }
  const { s, why } = findSaved(lib, screen)
  if (!s) return { say: why }
  const spec = { filters: s.spec?.filters || [], sort: s.spec?.sort || null, rank: s.spec?.rank || null, logic: s.spec?.logic || null }
  const hidden = hiddenRefusal(spec)
  if (hidden) return { say: `I didn't check your screen “${s.name}”: ${hidden}.` }
  // the member's OWN screen by id (the server reads it among THEIR screens only); a starter by its spec
  const own = s.kind === 'yours' && /^\d+$/.test(String(s.id))
  return { params: own ? { saved_id: Number(s.id) } : { spec: criteria(spec) }, name: `“${s.name}”`, unchecked: [] }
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

// ── SC-4 screener.nearMisses: the stocks that ALMOST made a screen (kind `screen.nearMisses`, model-isolated) ──────────
export const NEAR_KIND = 'screen.nearMisses'
const TEXT_PER_GROUP = 5
/** The normalisation, stated in every answer that ranks anything (owner: never an unstated or blended score). */
export const NORMALISATION = 'Closeness is ranked inside each condition only, never across conditions: by how far short a stock is as a share of '
  + 'the threshold (for a field compared with another field, of that stock\'s own value of the other field). A condition whose threshold is 0 '
  + 'is ranked by the raw shortfall, and a list, yes/no or grouped condition by ticker. No score mixes different conditions.'
const pctShare = (r) => (!finite(r) ? null : r === 0 ? 'exactly at the line' : `${trim((r * 100).toFixed(r * 100 >= 10 ? 0 : 1))}% short`)
function nearRow(c, r) {
  const v = r.missing ? 'no value' : r.value == null ? '—' : typeof r.value === 'number' ? fmtNum(r.value, c.unit) : String(r.value)
  const other = COL_OPS.has(c.op) && r.other_value != null ? ` vs ${c.other_label} ${fmtNum(r.other_value, c.unit) ?? r.other_value}` : ''
  return { v: `${v}${other}`, short: finite(r.shortfall) ? (fmtGap(r.shortfall, c.unit) || '—') : '—', share: pctShare(r.shortfall_rel) || '—' }
}

/** The member's answer from a `screen.nearMisses` envelope (pure). Fixed words for every no-data case. */
export function nearMissAnswer(envl, { name = 'that screen', unchecked = [] } = {}) {
  if (!envl || !['ok', 'partial'].includes(envl.status) || !envl.data || typeof envl.data !== 'object') {
    const why = envl?.status === 'refused' ? "that request wasn't allowed for this question, so nothing was read" : "the Screener couldn't answer just now"
    return `I couldn't find the near misses for ${name}: ${why}. Nothing is stated.`
  }
  const d = envl.data
  const k = d.max_missed || 1
  const counts = d.counts && typeof d.counts === 'object' ? d.counts : {}
  const n = (m) => Number(counts[String(m)]) || 0
  const groups = Array.isArray(d.groups) ? d.groups : []
  const multi = Array.isArray(d.multi) ? d.multi : []
  const lines = []
  const any = [1, 2, 3].slice(0, k).some(m => n(m))
  if (!any) lines.push(`No stock misses ${k === 1 ? 'exactly one condition' : `between one and ${k} conditions`} of ${name}.`)
  else {
    const parts = [1, 2, 3].slice(0, k).filter(m => n(m)).map(m => `${plural(n(m), 'stock')} ${n(m) === 1 ? 'misses' : 'miss'} ${m === 1 ? 'exactly one condition' : m}`)
    lines.push(`Near misses for ${name}: ${parts.join(', ')}.`)
  }
  if (groups.length) lines.push(NORMALISATION)
  for (const g of groups) {
    const shown = (g.rows || []).slice(0, TEXT_PER_GROUP).map(r => {
      const x = nearRow(g, r)
      return g.basis === 'none' ? `${r.symbol}${r.value != null ? ` (${x.v})` : ''}` : r.missing ? `${r.symbol} (no value)` : `${r.symbol} ${x.v} (${g.basis === 'share_of_threshold' ? x.share : `short by ${x.short}`})`
    })
    const more = (g.total || 0) - shown.length
    lines.push(`Missed only “${g.text}” (${plural(g.total || 0, 'stock')}${g.basis === 'none' ? ', by ticker' : ', closest first'}): ${shown.join(', ')}${more > 0 ? `, and ${more} more` : ''}.`)
  }
  for (const m of multi.slice(0, TEXT_PER_GROUP)) lines.push(`${m.symbol} misses ${m.missed}: ${m.conditions.map(c => c.text).join('; ')}.`)
  if ((d.multi_total || 0) > Math.min(multi.length, TEXT_PER_GROUP)) lines.push(`${d.multi_total - Math.min(multi.length, TEXT_PER_GROUP)} more miss two or more (listed by how many they miss, then by ticker).`)
  if (finite(d.outside_top_n) && d.outside_top_n > 0) lines.push(`${plural(d.outside_top_n, 'more stock')} pass every condition but sit outside the top ${d.top_n} the screen keeps by its weighted rank.`)
  if (unchecked.length) lines.push(`This screen's latest-session measures were not checked here (${unchecked.join('; ')}), so a stock listed may also miss one of those.`)
  const day = closeDay(envl.as_of)
  if (day) lines.push(`Values as of the ${day} close (nightly Screener snapshot).${envl.stale ? ' This snapshot is more than one session old.' : ''}`)
  const rows = groups.flatMap(g => (g.rows || []).map(r => { const x = nearRow(g, r); return { symbol: r.symbol, missed: g.text, value: x.v, short: x.short, share: x.share } }))
    .concat(multi.map(m => ({ symbol: m.symbol, missed: m.conditions.map(c => c.text).join('; '), value: m.conditions.map(c => nearRow(c, c).v).join('; '), short: '—', share: '—' })))
  return {
    text: lines.join('\n'),
    ...(rows.length ? { table: { columns: [{ key: 'symbol', label: 'Symbol' }, { key: 'missed', label: 'Missed condition' }, { key: 'value', label: 'Value' }, { key: 'short', label: 'Short by' }, { key: 'share', label: 'Share of threshold' }], rows } } : {}),
  }
}

/** screener.nearMisses: ONE isolated read, rendered for the member. */
export async function answerNearMisses(args) {
  const k = Number.isInteger(args?.max_missed) ? args.max_missed : null
  if (k != null && (k < 1 || k > 3)) return 'I can list stocks that miss one, two or three conditions. How many misses should I allow?'
  const show = Number.isInteger(args?.show) ? Math.min(25, Math.max(1, args.show)) : null
  const which = await screenFor(args?.screen ?? null)
  if (which.say) return which.say
  const turnId = currentTurnId()
  if (!turnId) return NO_TURN
  const envl = await readData('screen.nearMisses', { ...which.params, ...(k != null ? { max_missed: k } : {}), ...(show != null ? { show } : {}) }, { purpose: 'answer', turnId })
  return nearMissAnswer(envl, { name: which.name, unchecked: which.unchecked })
}
const nearServed = () => { try { return serverServesScan() === true && (serverDataKinds() || []).includes(NEAR_KIND) } catch { return false } }

let unregister = null
let unregisterNear = null
/** Idempotent; registers each capability only while the server serves Agent scans and lists its own kind. */
export function registerScanExplainCapability() {
  if (!unregisterNear && nearServed()) {
    unregisterNear = registerCapability({
      name: 'screener.nearMisses',      // a LITERAL: the server's local-only mirror rail reads it
      target: 'screener', query: true, surfaces: ['*'],
      localOnly: true,                  // ⛔ shown to the member; the model never sees a value (turn.LOCAL_ONLY_ACTIONS)
      summary: 'List the stocks that ALMOST made a screen: those missing exactly one of its conditions (or up to max_missed), grouped by the '
        + 'condition they miss and ranked inside it by how far short they are. UCT computes it and shows the member; you see none of the values.',
      hints: 'target = the screener entry ref. screen = null for the last screen run here (lastScreen), else an id from savedScreens. '
        + 'max_missed: null (= 1) unless they allow more ("missing up to two"), at most 3. show: rows per condition (null = 10, max 25). '
        + 'Use for "which stocks almost made my screen", "near misses", "closest to qualifying". reply: one short line, no figures.',
      args: { type: 'object', properties: { screen: { type: ['string', 'null'] }, max_missed: { type: ['integer', 'null'] }, show: { type: ['integer', 'null'] } }, required: ['screen', 'max_missed', 'show'], additionalProperties: false },
      absentAsNull: ['screen', 'max_missed', 'show'],
      answer: (_snap, args) => answerNearMisses(args),
    })
  }
  if (unregister || !explainServed()) return false
  unregister = registerCapability({
    name: 'screener.explain',           // a LITERAL: the server's local-only mirror rail reads it
    target: 'screener', query: true, surfaces: ['*'],
    localOnly: true,                    // ⛔ shown to the member; the model never sees a value (turn.LOCAL_ONLY_ACTIONS)
    summary: 'Check ONE stock against a screen\'s conditions: why it is or isn\'t in the results, which conditions it passes or fails, '
      + 'and how far it is from each threshold. UCT computes it and shows the member; you see none of the values.',
    hints: 'target = the screener entry ref. symbol = the ticker. screen = null for the last screen run here (lastScreen), else an id from savedScreens. '
      + 'Use for "why is X in / not in my results", "does X pass my screen", "how close is X to qualifying". reply: one short line, no figures.',
    args: { type: 'object', properties: { symbol: { type: 'string' }, screen: { type: ['string', 'null'] } }, required: ['symbol', 'screen'], additionalProperties: false },
    absentAsNull: ['screen'],
    answer: (_snap, args) => answerExplain(args),
  })
  return true
}

export function _resetScanExplainForTest() {
  for (const u of [unregister, unregisterNear]) { if (u) { try { u() } catch { /* ignore */ } } }
  unregister = null
  unregisterNear = null
}
