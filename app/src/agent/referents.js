// ── REFERENT RESOLVER (C:/w/REFERENT-RESOLVER.md rev 2) ─────────────────────────────────────────────────────────────────
//
// "Which chart(s) does this request mean?", answered from what is KNOWN — never from a new phrase list (it reuses the
// existing readers only). Family 1 (this module's first version): the LIVE REFERENT — the one chart the immediately
// previous member turn changed — identifies a plan whose words name no chart ("now log scale", "line chart too",
// "switch that to log") instead of asking "Which chart?" again.
//
// FROZEN SIGNATURE (C1 plugs its attribute resolver into the `named` outcome; family 3 adds `name`):
//   resolveReferent({ host, text, ops, memory, epoch, selected, opCharts }) →
//     { kind: 'named', charts }  — the words name a chart: today's readers decide (C1 will fill `charts`; null for now)
//     { kind: 'click', charts }  — a live click: today's rule decides
//     { kind: 'referent', charts, from: 'chart' }   — the live referent, valid by every rule below
//     { kind: 'none', why }      — the caller asks exactly as it does today
// Callers act ONLY on `referent`, and only when the plan's charts EQUAL `charts` (never broadened from one chart to many).
//
// ⛔ SAFETY (each a pinned negative case, agentReferentResolver.test.js / agentReferentFollowUp.test.jsx):
//   • no referent, or not the IMMEDIATELY previous turn (an unrelated message since)           → none
//   • that turn did not LAND cleanly (AUDIT R1): a card, a failure, a stop, a later fault          → none
//   • the board changed since, read LIVE (AUDIT R2): a chart added / removed, the chart re-symboled → none
//   • the turn changed several charts: family 2's SET referent instead (below) — never the single-chart one
// FAMILY 2 (the SET the previous turn changed: "put those two on a log scale", "log scale as well", "switch them to …"): the same
// validity rules, every chart of the set re-checked on the live board, and the plan's charts EQUAL to the set. The words may
// point back at the set ("them", "those (two)", "both") but never at the board ("all", "every chart", "the rest / others"), a
// place, a name, an exclusion or a count that differs from the set.
//   • the words name / point at / exclude any chart, name a set, a place or a count                 → not `referent`
//   • an INDEFINITE chart object ("a chart", "another one", "close one") — a W1 question stays one  → none
//   • a plan op whose charts `opCharts` cannot read (a board op: resize, move, link, remove)       → none
// FAMILY 3 (a COMPANY NAME: "put tesla on a weekly chart", "make the nvidia one hourly"): { kind: 'name', charts, ticker } when the
// app's own ticker search (groundSymbols' cached verdict — the caller grounds first, bounded) grounds the words' one name to a
// ticker exactly ONE chart shows, the words say nothing else about which chart, and the plan writes exactly that chart. ⛔ Never a
// guess (AUDIT R3, each pinned in agentReferentName.test.js): more than NAME_LOOKUPS_MAX spans to look up, a word with no verdict (no
// answer in time), an ambiguous name, two names, a ticker on no chart / on 2+ charts → none; a name that is a VALUE of the plan
// ("change nvidia to tesla") is never a target. nameConflict: a plan that writes a chart NOT showing the named company is asked.

import { getCapability, getTargetKind } from './capabilities'
import { chartsNamedBy, chartRefOf, pointsAtChart, wordsNameASet, saysOtherChart, chartishWord, POS_WORDS, MANY_COUNT, OTHER_CHARTS, REST_OF_BOARD, COUNT_WORDS, isOrdinary, valuesOf, TARGET_CHECK_FAILED, changeWordsOf, targetTickers } from './deixis'
import { plainSymbolWord } from './nl/lexicon'
import { groundingOf, groundingInText, candidatesText, normName } from './nl/tickers'
import { excludedCharts, spatialConstraints, UNPLACED, XO_INDEF_BEFORE, bareQuantifier, exceptMatches, exceptForm, NEG_EXCEPT, NEG_GEN_RE, NEG_GEN_STAY_RE } from './spatialCheck'

const upper = (s) => String(s || '').trim().toUpperCase()

/** ⏳ STUB until W3 lands its shared op→charts helper (same signature): the chart refs one op writes, or null when they
 *  cannot be read — a target kind that is not chart-backed (a board op: resize, move, link, a widget removal) is unreadable
 *  here, so it never passes as "identified". */
export function opCharts(host, op) {
  try {
    const cap = getCapability(op?.action)
    const kind = cap ? getTargetKind(cap.target) : null
    if (!cap || !kind) return null
    if (cap.query) return new Set()
    const snap = (kind.list(host) || []).find(s => s.ref === op.target)
    const c = snap ? chartRefOf(kind, snap) : null
    return c ? new Set([c]) : null
  } catch { return null }
}

/** The charts a whole plan writes, or null when any op's charts are unreadable. */
export function planCharts(host, ops, oc = opCharts) {
  const out = new Set()
  for (const o of ops || []) {
    const s = oc(host, o)
    if (!s) return null
    for (const c of s) out.add(c)
  }
  return out
}

/** An INDEFINITE chart object in the words ("make a chart weekly", "another one", "close one"): spatialCheck's own
 *  indefinite reader (XO_INDEF_BEFORE) ending on a chart word, or deixis's "another / a different" chart. */
export function indefiniteChart(text) {
  const s = String(text || '')
  if (saysOtherChart(s)) return true
  for (const m of s.matchAll(/[A-Za-z]+/g)) {
    if (!chartishWord(m[0])) continue
    if (XO_INDEF_BEFORE.test(`${s.slice(0, m.index + m[0].length)} `)) return true
  }
  return false
}

/** Do the words themselves say anything about WHICH chart (a name anywhere — an excluded one included —, a pointer, a set,
 *  a place, a count, an exclusion)? Then the live referent is never consulted. */
function wordsSayWhich(text, live, sel, subject) {
  const s = String(text || '')
  if (chartsNamedBy(s, live, sel).size) return 'named'
  if (pointsAtChart(s, { chartOp: false, charts: live })) return 'pointer'
  if (wordsNameASet(s)) return 'set'
  // any position word at all ("the top two", "on the left"): a place is the words' to say (the spatial rail / C1), never the referent's
  if (new RegExp(POS_WORDS.source, 'i').test(s)) return 'place'
  const k = spatialConstraints(s, live, sel, { subject })
  if (k.allowed || k.excluded.size || k.count != null) return 'spatial'
  const ex = excludedCharts(s, live, sel, { subject })
  if (ex.size || ex.unoffered?.size || ex.unoffered?.length || ex.has?.(UNPLACED)) return 'excluded'
  return null
}

/** The live referent: the one chart the immediately previous member turn changed, landed cleanly, on this unchanged board. */
export function liveChartReferent({ host, memory, epoch }) {
  try {
    const now = memory?.currentTurn?.()
    const t = memory?.lastTurn?.(epoch)
    if (!t || typeof now !== 'number' || t.id !== now - 1) return { why: 'no-previous-change' }
    if (!memory.turnLanded?.(t.id)) return { why: 'not-landed' }
    if (t.charts.length !== 1) return { why: 'several-charts' }
    const s = memory.subject?.('chart', epoch)
    if (!s?.ref || s.ref !== t.charts[0]) return { why: 'no-subject' }
    // ⛔ R2: the LIVE board, now — never a stored flag
    const live = host?.charts?.list?.() || []
    const chart = live.find(c => c.ref === s.ref)
    if (!chart) return { why: 'board-changed' }
    if (s.symbol && upper(chart.symbol) !== s.symbol) return { why: 'board-changed' }
    if (!Array.isArray(s.board)) return { why: 'board-unknown' }
    const was = [...s.board].sort().join('|'), is = live.map(c => c.ref).sort().join('|')
    if (was !== is) return { why: 'board-changed' }
    return { ref: s.ref }
  } catch { return { why: 'unreadable' } }
}

/** family 2: the SET (2+ charts) the immediately previous member turn changed, landed cleanly, every chart of it on the LIVE board
 *  showing the symbol it showed then, on an unchanged board. → { refs } | { why } */
export function liveSetReferent({ host, memory, epoch }) {
  try {
    const now = memory?.currentTurn?.()
    const t = memory?.lastTurn?.(epoch)
    if (!t || typeof now !== 'number' || t.id !== now - 1) return { why: 'no-previous-change' }
    if (!memory.turnLanded?.(t.id)) return { why: 'not-landed' }
    if (t.charts.length < 2) return { why: 'not-a-set' }
    const live = host?.charts?.list?.() || []
    for (const c of t.charts) if (!live.some(x => x.ref === c)) return { why: 'board-changed' }
    if (!Array.isArray(t.board) || !t.symbols) return { why: 'board-unknown' }
    for (const c of t.charts) {
      if (!t.symbols[c]) return { why: 'board-unknown' }
      if (upper(live.find(x => x.ref === c).symbol) !== upper(t.symbols[c])) return { why: 'board-changed' }
    }
    const was = [...t.board].sort().join('|'), is = live.map(c => c.ref).sort().join('|')
    if (was !== is) return { why: 'board-changed' }
    return { refs: new Set(t.charts) }
  } catch { return { why: 'unreadable' } }
}

/** What the conversation's live referent is now — one chart or the set — or why there is none. (The prompt's `subject_charts`.) */
export function liveReferent({ host, memory, epoch }) {
  const one = liveChartReferent({ host, memory, epoch })
  if (one.ref) return { refs: new Set([one.ref]), from: 'chart' }
  if (one.why !== 'several-charts') return { why: one.why }
  const set = liveSetReferent({ host, memory, epoch })
  return set.refs ? { refs: set.refs, from: 'set' } : { why: set.why }
}

/** (#4010) Does the text carry ANY exclusion / keep cue the rails' readers know, placed or not? The raw matches of the same readers
 *  (spatialCheck's EXCEPT, NEG_EXCEPT, the general negation cue NEG_GEN_RE, the keep cue NEG_GEN_STAY_RE) before any placement:
 *  "but leave the first" is a cue even when no reader can say which chart it means. No new phrase literals. */
export function hasExclusionCue(text) {
  const s = String(text || '')
  if (exceptMatches(s).length) return true
  if ([...exceptForm(s).matchAll(NEG_EXCEPT)].length) return true
  return [...s.matchAll(NEG_GEN_RE)].length > 0 || [...s.matchAll(NEG_GEN_STAY_RE)].length > 0
}

/** Family 3 (AUDIT R3): at most this many ticker-search LOOKUPS per turn. They run at once, in ONE round, under the one
 *  NAME_SEARCH_MS (1.5 s) bound, so the cap bounds the search fan-out; the latency bound is the single timer, whatever the count. */
export const NAME_LOOKUPS_MAX = 3

const nameWordOf = (host, on, w) => { const lw = w.toLowerCase(); return !on.has(upper(w)) && !isOrdinary(lw) && plainSymbolWord(lw, host, w) }

/** The words that could be a company name: in the CHANGE words (deixis' own reader, as the target-ticker rail reads them: "…and email
 *  me a screenshot" is no chart's name), not a board symbol, not one of the app's own words (the lexicon) or an ordinary word. */
export function nameCandidates(text, host) {
  const on = new Set((host?.charts?.list?.() || []).map(c => upper(c.symbol)))
  const out = []
  for (const m of changeWordsOf(text).matchAll(/[A-Za-z]+/g)) {
    const lw = m[0].toLowerCase()
    if (!out.includes(lw) && nameWordOf(host, on, m[0])) out.push(lw)
  }
  return out
}

/** (multi-word names) The candidate SPANS: maximal runs of name words (nameCandidates' rule) in the change words, joined only by
 *  spaces — one ticker-search lookup each. A company name with an app or ordinary word in it ("bank of america") is found from its
 *  span ("america") by groundSpans, which reads the search's rows against the member's whole words. → [{ phrase, words }] */
export function nameSpans(text, host) {
  const on = new Set((host?.charts?.list?.() || []).map(c => upper(c.symbol)))
  const s = changeWordsOf(text)
  const spans = []
  let run = []
  const close = () => { if (run.length) spans.push({ phrase: s.slice(run[0].i, run[run.length - 1].end).toLowerCase(), words: run.map(t => t.w.toLowerCase()) }); run = [] }
  for (const m of s.matchAll(/[A-Za-z]+/g)) {
    const t = { w: m[0], i: m.index, end: m.index + m[0].length }
    if (!nameWordOf(host, on, m[0])) { close(); continue }
    if (run.length && !/^\s+$/.test(s.slice(run[run.length - 1].end, t.i))) close()
    run.push(t)
  }
  close()
  const seen = new Set()
  return spans.filter(x => !seen.has(x.phrase) && seen.add(x.phrase))
}

/** What to look up this turn, NAME_LOOKUPS_MAX at most, all in one round: every span once (its phrase), then — while the budget
 *  lasts — the single words of a MULTI-word span (they only ever raise a doubt: a word alone is never the multi-word company).
 *  More spans than the cap → { ceiling } (none looked up: the turn asks as today). */
export function nameLookups(text, host) {
  const spans = nameSpans(text, host)
  if (spans.length > NAME_LOOKUPS_MAX) return { ceiling: true, lookups: [], spans }
  const lookups = spans.map(x => x.phrase)
  for (const x of spans) if (x.words.length > 1) for (const w of x.words) if (lookups.length < NAME_LOOKUPS_MAX && !lookups.includes(w)) lookups.push(w)
  return { ceiling: false, lookups, spans }
}

// ⛔ only a COMPANY NAME (AUDIT-2 #4015): a word the search knows only as a ticker ("couple" → COUPLE, "now" → NOW) is an everyday
// word here — a ticker typed as a ticker is the target-ticker rail's own (targetTickerConflict), never this reader's
const nameOf = (v) => (v && v.kind === 'name' && v.ticker ? upper(v.ticker) : null)

/** The ticker search's verdicts on those spans, read in THIS text (groundSpans; an exact verdict cached by groundSymbols stands in
 *  when there is none) → null (no span) | { ceiling } | { names: [{ word, ticker }], ambiguous, unanswered, partial }. A span the
 *  search does not know ("kindly") is no name; a name that is the plan's VALUE is left out. ⛔ PARTIAL: a company name that covers
 *  only PART of the span ("tesla motors" → Tesla) is a doubt, never the name. */
function readNames(host, text, ops) {
  const { ceiling, spans } = nameLookups(text, host)
  if (!spans.length) return null
  if (ceiling) return { ceiling: true }
  const values = valuesOf(ops)
  const out = { names: [], ambiguous: [], unanswered: [], partial: [] }
  for (const { phrase, words } of spans) {
    if (words.every(w => values.has(upper(w)))) continue
    const v = groundingInText(phrase, text) || groundingOf(phrase)
    if (!v) { out.unanswered.push(phrase); continue }
    if (v.kind === 'ambiguous') { out.ambiguous.push(phrase); continue }
    const t = nameOf(v)
    if (t && values.has(t)) continue
    // a single word of a MULTI-word span that names a company on its own (looked up while the budget lasted): with no name for the
    // span, or another company than the span's → a doubt ("tesla motors" → Tesla), never the name
    const inner = words.length > 1 ? [...new Set(words.map(w => nameOf(groundingInText(w, text) || groundingOf(w))).filter(x => x && !values.has(x)))] : []
    if (inner.some(x => x !== t)) { out.partial.push(phrase); continue }
    if (!t) continue
    const covered = ` ${v.phrase || normName(v.name || '') || phrase} `
    if (words.some(w => !covered.includes(` ${w} `))) { out.partial.push(phrase); continue }
    out.names.push({ word: phrase, ticker: t, name: covered.trim() })
  }
  return out
}

// a span or company-name phrase as a word-bounded pattern over the member's words (normName's separators between its words)
const escRe = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const phraseRe = (p) => new RegExp(`\\b${String(p).trim().split(/\s+/).map(escRe).join("[\\s.,'’&()/-]+")}\\b`, 'gi')
/** Beside a company name, do the words say anything else about which chart (a place, a set, the board, a count, an exclusion)? */
function nameWordsElsewhere(text, live, words) {
  const s = String(text || '')
  // an indefinite / other chart: "a new tesla chart", "another tesla chart" (spatialCheck's indefinite reader, on the words before the name)
  if (saysOtherChart(s)) return 'indefinite'
  // ⛔ (#4034) before EVERY word-bounded occurrence of the span AND of the company name it matched ("a bank of america chart": the
  // indefinite is before "bank", not before the span "america"); a name inside a longer word ("teslafans") is no occurrence
  for (const w of new Set(words.filter(Boolean))) {
    for (const m of s.matchAll(phraseRe(w))) if (XO_INDEF_BEFORE.test(s.slice(0, m.index))) return 'indefinite'
  }
  if (new RegExp(POS_WORDS.source, 'i').test(s)) return 'place'
  if (wordsNameASet(s)) return 'set'
  if (new RegExp(MANY_COUNT.source, 'i').test(s) || new RegExp(REST_OF_BOARD.source, 'i').test(s) || new RegExp(OTHER_CHARTS.source, 'i').test(s) || bareQuantifier(s, { rest: true })) return 'board'
  const k = spatialConstraints(s, live, null, {})
  if (k.allowed || k.excluded.size || k.count != null) return 'spatial'
  if (hasExclusionCue(s)) return 'exclusion-cue'
  return null
}

/** Family 3: the one chart a company name means → { kind: 'name' } | { kind: 'none', why } | null (no name in the words). */
function nameReferent(host, text, ops, live, oc) {
  const n = readNames(host, text, ops)
  if (!n) return null
  if (n.ceiling) return { kind: 'none', why: 'name-ceiling' }
  if (n.unanswered.length) return { kind: 'none', why: 'name-unanswered' }
  if (n.ambiguous.length) return { kind: 'none', why: 'name-ambiguous' }
  if (n.partial.length) return { kind: 'none', why: 'name-partial' }
  if (!n.names.length) return null
  const tickers = new Set(n.names.map(x => x.ticker))
  if (tickers.size > 1) return { kind: 'none', why: 'names-several' }
  const [t] = tickers
  const hits = live.filter(c => upper(c.symbol) === t)
  if (!hits.length) return { kind: 'none', why: 'name-not-on-board' }
  if (hits.length > 1) return { kind: 'none', why: 'name-on-several' }
  const elsewhere = nameWordsElsewhere(text, live, n.names.flatMap(x => [x.word, x.name]))
  if (elsewhere) return { kind: 'none', why: elsewhere }
  const planned = planCharts(host, ops, oc)
  if (!planned) return { kind: 'none', why: 'plan-unreadable' }
  if (planned.size !== 1 || !planned.has(hits[0].ref)) return { kind: 'none', why: 'plan-not-name' }
  return { kind: 'name', charts: new Set([hits[0].ref]), ticker: t }
}

/** Family 3 (the target-ticker rail's companion, AUDIT 11-13): a plan that writes a chart NOT showing the company the words name
 *  ("make Microsoft weekly" with AMD shown), or any write beside an AMBIGUOUS name, is asked — never a guess. → { ask } | null */
export function nameConflict({ host, text, ops, pickedRefs = [] }) {
  try {
    if ((pickedRefs || []).some(Boolean)) return null
    const live = host?.charts?.list?.() || []
    const n = readNames(host, text, ops)
    if (!n || n.ceiling) return null
    const written = planCharts(host, ops, opCharts)
    if (!written || !written.size) return null
    // the target-ticker rail's own rule: a written chart the words already account for — it shows a ticker or a name they say, or
    // they name it another way ("the SPY chart … and then buy 100 shares") — is never asked about here
    const said = new Set([...n.names.map(x => x.ticker), ...targetTickers(text, live, new Map(), null)])
    const named = chartsNamedBy(changeWordsOf(text), live, null)
    const unexplained = [...written].map(r => live.find(c => c.ref === r)).filter(c => c && !said.has(upper(c.symbol)) && !named.has(c.ref))
    if (!unexplained.length) return null
    const c = unexplained[0]
    if (n.ambiguous.length) {
      const w = n.ambiguous[0]
      return { ticker: null, ask: { text: `Which ${w} do you mean: ${candidatesText(w, text)}? Nothing has changed yet.` } }
    }
    // a multi-word name only PART of which names a company: never a guess either way
    if (n.partial.length) return { ticker: null, ask: { text: TARGET_CHECK_FAILED } }
    const first = n.names[0]
    if (!first) return null
    const where = live.some(x => upper(x.symbol) === first.ticker) ? '' : ` ${first.ticker} isn't on a chart here.`
    return { ticker: first.ticker, ask: { text: `You named ${first.word} (${first.ticker}), but ${c.label || 'that chart'} shows ${upper(c.symbol) || 'something else'}.${where} Which chart do you mean? Nothing has changed yet.` } }
  } catch {
    return { ticker: null, failed: true, ask: { text: TARGET_CHECK_FAILED } }          // ⛔ fail closed: an unread check never writes
  }
}

/** For a SET referent of `size` charts: do the words point anywhere but back at that set? → a reason, or null. */
function setWordsElsewhere(text, live, size) {
  const s = String(text || '')
  if (pointsAtChart(s, { chartOp: false, charts: live })) return 'pointer'
  if (new RegExp(POS_WORDS.source, 'i').test(s)) return 'place'
  if (new RegExp(REST_OF_BOARD.source, 'i').test(s) || new RegExp(OTHER_CHARTS.source, 'i').test(s) || bareQuantifier(s, { rest: true })) return 'board'
  const many = new RegExp(MANY_COUNT.source, 'i').exec(s)
  if (many && !many[1]) return 'board'
  if (many && many[1] && size !== 2) return 'count'
  for (const m of s.matchAll(/[A-Za-z]+/g)) { const n = COUNT_WORDS[m[0].toLowerCase()]; if (n && n !== size) return 'count' }
  const k = spatialConstraints(s, live, null, {})
  if (k.allowed || k.excluded.size) return 'spatial'
  if (k.count != null && k.count !== size) return 'count'
  const ex = excludedCharts(s, live, null, {})
  if (ex.size || ex.unoffered?.size || ex.unoffered?.length || ex.has?.(UNPLACED)) return 'excluded'
  // ⛔ (#4010) any exclusion / keep cue the readers know but could not place ("…but leave the first"): a plan on the whole set would
  // write the chart the member set aside, so the set never authorises it (the normal card / question instead)
  if (hasExclusionCue(s)) return 'exclusion-cue'
  return null
}

export function resolveReferent({ host, text, ops, memory, epoch = null, selected = null, opCharts: oc = opCharts }) {
  try {
    const live = host?.charts?.list?.() || []
    const said = wordsSayWhich(text, live, selected, null)
    if (said === 'named') return { kind: 'named', charts: null }
    if (selected) return { kind: 'click', charts: new Set([selected]) }
    // ⭐ family 3: a company name the ticker search grounds to exactly one chart (or why it cannot be one: never a guess). Before
    // the indefinite reader, which reads "the nvidia one" as "one"; the name's own indefinite ("a new tesla chart") is read below
    const nm = nameReferent(host, text, ops, live, oc)
    if (nm) return nm
    if (indefiniteChart(text)) return { kind: 'none', why: 'indefinite' }
    const r = liveChartReferent({ host, memory, epoch })
    if (!r.ref && r.why === 'several-charts') {
      // ⭐ family 2: the SET the previous turn changed
      const set = liveSetReferent({ host, memory, epoch })
      if (!set.refs) return { kind: 'none', why: set.why }
      const elsewhere = setWordsElsewhere(text, live, set.refs.size)
      if (elsewhere) return { kind: 'none', why: elsewhere }
      const planned = planCharts(host, ops, oc)
      if (!planned) return { kind: 'none', why: 'plan-unreadable' }
      if (planned.size !== set.refs.size || [...planned].some(c => !set.refs.has(c))) return { kind: 'none', why: 'plan-not-referent' }
      return { kind: 'referent', charts: new Set(set.refs), from: 'set' }
    }
    if (said) return { kind: 'none', why: said }
    if (!r.ref) return { kind: 'none', why: r.why }
    const planned = planCharts(host, ops, oc)
    if (!planned) return { kind: 'none', why: 'plan-unreadable' }
    if (planned.size !== 1 || !planned.has(r.ref)) return { kind: 'none', why: 'plan-not-referent' }
    return { kind: 'referent', charts: new Set([r.ref]), from: 'chart' }
  } catch { return { kind: 'none', why: 'unreadable' } }
}
