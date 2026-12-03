// ── M1 PR2a · PER-STEP TARGETS (design §1.3; AUDIT S4 / S5 / S8) — pure: the board, the words and the plan in, a verdict out ──
//
// groundSpan   which chart(s) ONE step's own words point at, composing the resolvers that already exist (M1-D6, no word list):
//                named   chartsNamedBy(changeWordsOf(span))            deixis
//                click   the selected chart, when the span points at it (pointsAtClick) or names no chart at all
//                pronoun an anaphor in the span → an earlier step's chart in the same row; else the conversation's subject
//                set     wordsNameASet(span) → the board minus excludedCharts(WHOLE message) (exclusions stay whole-message)
//                answer  the member's pick on UCT's own question (pickedRefs)
//                only    the board has one chart
//                unresolved — none of the above (S8 ii: such a step is never judged by T1)
// checkSteps   T1 crossed plan · T2 a claimed target vs its quote's grounding · T3 an unmapped multi-chart plan
//              → { ok, methods } | { ask, rule } | { card, rule } | { decline: 'step-target' } (instant paths)
//
// Nothing here writes, asks or runs anything: the caller decides what a verdict does (shadow: recorded only; `on`
// only for the listed admin with env on, ON-2; verdicts recorded for the report). Never throws: a surprise is { card } under `on`, and is
// only recorded under shadow (design §1.3 "a check that throws").

import { chartsNamedBy, changeWordsOf, pointsAtClick, wordsNameASet, chartRefOf, tfOfWord } from '../deixis'
import { getCapability, getTargetKind } from '../capabilities'
import { gateExcludedCharts } from '../spatialCheck'
import { CLAUSE_SEP } from '../compound'
import { STARTS_REQUEST, INDICATOR } from '../nlm1/followups'
import { tickersIn } from '../multiChart'
import { parseTimeframe } from '../capabilities/timeframeWords'
import { CHART_TIMEFRAMES } from '../capabilities/chart'

const ANAPHOR = /\b(?:it|its|that\s+(?:chart|one|ticker|stock|symbol|name)|them|those)\b/i
// "…on the other chart", "…to my other chart" — the DESTINATION named by contrast with the chart the request is anchored on. Only
// after a destination preposition: "make it look like the other chart" names a SOURCE (the anchor is still what is written), and
// "the other one" is as often an indicator or a line as a chart — both stay with the readers below.
const OTHER_CHART = /\b(?:to|on|onto|into|in)\s+(?:the|my|your|that)\s+other\s+(?:chart|cell)\b/i
const CHART_WORD = /\b(?:chart|charts|one|ones|cell|pane|left|right|top|bottom|upper|lower|middle|first|second|third|fourth|last)\b/i
const slice = (message, span) => (span ? String(message || '').slice(span.start, span.end) : '')
// a deictic with no noun ("do that", "those too", "over there"): a pointer, never an elided object
const DEICTIC = /\b(?:that|these|those|there)\b/i
// (AUDIT-1, 12-01) the join right before a clause: the separator characters (compound.js' SEP: "," ";" ". " "? " "! ") and an
// "and" / "then" / "and then" between the clause before it and this one. A sentence end in it (".", "?", "!") or a line break
// is a SENTENCE break — never a join inside one sentence.
const JOIN_TAIL = /[^\p{L}\p{N}$]*(?:\b(?:and\s+then|and|then)\b[^\p{L}\p{N}$]*)?$/iu
const SENTENCE_BREAK = /[.!?\n\r]/
const sentenceBreakBefore = (message, at) => SENTENCE_BREAK.test(JOIN_TAIL.exec(String(message || '').slice(0, at))?.[0] || '')
// the clause right before `span` in the SAME SENTENCE (segmentSpans): the part of span's own clause before it when span starts
// inside one (deriveSteps reads a joined clause part by part), else the last clause that ends before it. null for the first
// clause, and null across a sentence break (AUDIT-1: "What's SPY doing? Switch to weekly." stays master's: the click / the only
// chart / unresolved).
function clauseBefore(message, span, ctx) {
  if (!span || !(span.start > 0)) return null
  if (sentenceBreakBefore(message, span.start)) return null
  const segs = segmentSpans(message, { live: ctx.live || null, sel: ctx.sel || null })
  const inside = segs.find(s => s.start < span.start && span.start < s.end)
  if (inside) return slice(message, { start: inside.start, end: span.start }).trim() ? { start: inside.start, end: span.start } : null
  return segs.filter(s => s.end <= span.start).pop() || null
}
const ref = (kind, r, method, extra = {}) => ({ kind, ref: r, quote: null, method, ...extra })

/**
 * The charts ONE step's span points at.
 * ctx: { message, live: [{ ref, label, symbol, position, group }], sel, subject, pickedRefs, before: Map<stepId, TargetRef[]> }
 * → TargetRef[] (never empty: [{ method: 'unresolved', ref: null }] when nothing grounds it)
 */
export function groundSpan(span, ctx = {}) {
  try {
    const message = String(ctx.message || '')
    const live = Array.isArray(ctx.live) ? ctx.live : []
    const sel = ctx.sel || null
    const text = span ? slice(message, span) : ''
    if (!span) {                                       // a click entry: the click is what it is about
      if (sel) return [ref('chart', sel, 'click')]
      return [ref('chart', null, 'unresolved')]
    }
    const named = chartsNamedBy(changeWordsOf(text), live, sel)
    if (named.size) return [...named].map(r => ref('chart', r, 'named'))
    // (AUDIT-accepted deviation, 11-29, with its conditions) an explicit pointer at the click ("this one", "the one I clicked")
    // is the click; otherwise a pronoun's antecedent IN THIS MESSAGE outranks the click — ONLY the step right before the
    // pronoun's clause, and ONLY when that step grounds to EXACTLY ONE chart (or one placeholder of a chart it creates). 0 or 2+
    // fall through to the click / subject / set chain: never a pick among them. The click outranks the conversation's memory (S6).
    if (sel && pointsAtClick(text) && !wordsNameASet(text)) return [ref('chart', sel, 'click')]
    // (criterion F, 11-30) "…on the other chart" / "…to my other chart" names the chart that is NOT the one the request is anchored on — the
    // click, else the chart of the step right before it, else the conversation's subject. It is never that anchor: a pronoun in the
    // same words ("put IT on the other chart too") is the thing moved, not the chart. Exactly one other chart → that chart; otherwise
    // the existing chain decides (AUDIT R2: never unresolved here — an unjudged write would loosen the wrong-chart check).
    if (OTHER_CHART.test(text) && !wordsNameASet(text)) {
      const prev = [...(ctx.before?.entries?.() || [])].pop()
      const prevOne = prev ? prev[1].filter(t => t.ref && t.method !== 'unresolved') : []
      const anchor = sel || (prevOne.length === 1 ? prevOne[0].ref : null) || (ctx.subject && live.some(c => c.ref === ctx.subject) ? ctx.subject : null)
      const others = anchor ? live.filter(c => c.ref !== anchor) : []
      if (others.length === 1) return [ref('chart', others[0].ref, 'named')]
      // (AUDIT R2) no anchor, or 2+ other charts: NOT unresolved (never judged) — the chain below, as before this rule
    }
    const anaphor = ANAPHOR.test(text)
    if (anaphor) {
      const prev = [...(ctx.before?.entries?.() || [])].pop()
      const one = prev ? prev[1].filter(t => t.ref && t.method !== 'unresolved') : []
      if (one.length === 1) return [ref('chart', one[0].ref, 'pronoun', { antecedent: { step: prev[0] } })]
    }
    // (12-01, implicit target) a clause that refers to NO chart at all — nothing named, no pronoun, no pointer, no chart word, no
    // set ("Add a 20 EMA to SPY and switch to the 1-hour timeframe", "Put SPY on a log scale and make 1-hour") continues the
    // clause before it IN THIS MESSAGE: its elided object is that clause's chart(s), as the pronoun rule above takes the step
    // before it. Only when the clause before grounds (from its own words, recursively) to a resolved chart; otherwise the click,
    // the board's only chart, or unresolved, as before. A clause that stands alone (the first, or the whole message) never takes it:
    // "switch to weekly" with a chart clicked is the click.
    if (!anaphor && !CHART_WORD.test(text) && !wordsNameASet(text) && !pointsAtClick(text) && !DEICTIC.test(text)) {
      const prev = clauseBefore(message, span, ctx)
      if (prev) {
        const g = groundSpan(prev, { ...ctx, before: new Map() }).filter(t => t.ref && t.method !== 'unresolved')
        if (g.length) return g.map(t => ref('chart', t.ref, t.method === 'set' ? 'set' : 'pronoun', t.method === 'set' ? { set: t.set } : { antecedent: { clause: 'elided' } }))
      }
    }
    if (sel && !CHART_WORD.test(text) && !wordsNameASet(text)) return [ref('chart', sel, 'click')]
    if (anaphor && ctx.subject && live.some(c => c.ref === ctx.subject)) return [ref('chart', ctx.subject, 'pronoun', { antecedent: { memory: 'subject' } })]
    if (wordsNameASet(text)) {
      const ex = (() => { try { return gateExcludedCharts(message, live, sel, { subject: ctx.subject || null }) } catch { return new Set() } })()
      const members = live.map(c => c.ref).filter(r => !ex.has(r))
      const excluded = [...ex].filter(x => typeof x === 'string')
      // (AUDIT-1, 12-02) a set that excludes EVERY live chart ("all charts except NVDA", NVDA the only chart) grounds to NO chart —
      // an explicit empty set (ref null, method 'set'), never [] and never unresolved: T1 judges the step, so any write in it is
      // outside every step (a card; an instant reading declines)
      if (!members.length && live.length) return [ref('chart', null, 'set', { set: { members: [], excluded }, excludedAll: true })]
      return members.map(r => ref('chart', r, 'set', { set: { members, excluded } }))
    }
    if (Array.isArray(ctx.pickedRefs) && ctx.pickedRefs.length) return ctx.pickedRefs.map(r => ref('chart', String(r), 'answer'))
    if (live.length === 1) return [ref('chart', live[0].ref, 'only')]
    return [ref('chart', null, 'unresolved')]
  } catch {
    return [ref('chart', null, 'unresolved')]
  }
}

// ── where a CLAUSE starts (AUDIT-2, 11-29: "open NVDA and AMD charts" is ONE clause — a coordinated list never is two) ──
// compound.js's separator cuts at every "and" / comma; a cut is a clause boundary ONLY when:
//   the separator itself says so — "then", ";", a sentence end;
//   the next conjunct STARTS a request — a verb head (nlm1/followups' STARTS_REQUEST: the existing clause reader's verbs); or
//   both conjuncts are COMPLETE predicates with the verb gapped — each names a chart (a ticker, or a place on this board) AND
//   carries its own value (a timeframe, an indicator): "NVDA weekly please, and AMD monthly", "weekly for NVDA, monthly for AMD".
// A list item has no value of its own ("open NVDA | AMD charts", "show AAPL | MSFT on the weekly", "add the 20 | 50 ema"): it
// joins the clause before it. No word list here: every reader is an existing one.
const HARD_SEP = /then|;|[.!?]/i
const wordsOf = (t) => String(t || '').toLowerCase().split(/[^a-z0-9.$]+/).filter(Boolean)
// (either existing timeframe reader: the capability args' parseTimeframe, or deixis' tfOfWord — "1M" is UCT's 1 minute)
const isTf = (x) => !!(parseTimeframe(x, CHART_TIMEFRAMES) || tfOfWord(x))
const hasTimeframe = (t) => { const w = wordsOf(t); return w.some((x, i) => isTf(x) || (w[i + 1] && isTf(`${x} ${w[i + 1]}`))) }
const hasIndicator = (t) => { const w = wordsOf(t); for (let i = 0; i < w.length; i++) for (let n = 1; n <= 4 && i + n <= w.length; n++) if (INDICATOR.test(w.slice(i, i + n).join(' '))) return true; return false }
const namesAChart = (t, b) => tickersIn(t).length > 0 || (Array.isArray(b.live) && b.live.length > 0 && chartsNamedBy(t, b.live).size > 0) || (!!b.sel && pointsAtClick(t) && !wordsNameASet(t))
const complete = (t, b) => namesAChart(t, b) && (hasTimeframe(t) || hasIndicator(t))
// a verb head first, or after ONE leading word ("also switch …", "please add …")
const verbHead = (t) => { const s = String(t).trim(); return STARTS_REQUEST.test(s) || STARTS_REQUEST.test(s.replace(/^\S+\s+/, '')) }
const startsClause = (sep, prev, next, b) => HARD_SEP.test(sep) || verbHead(next) || (complete(prev, b) && complete(next, b))

/** compound.js's own cuts, every one (offsets only) — what segmentSpans joins back where no clause starts. */
export function rawSpans(message) {
  const s = String(message || '')
  const parts = s.split(CLAUSE_SEP)
  const raw = []
  for (let i = 0, pos = 0; i < parts.length; i++) {
    const p = parts[i]
    if (i % 2 === 0 && p.trim()) {
      const lead = p.length - p.trimStart().length
      raw.push({ start: pos + lead, end: pos + p.trimEnd().length, sep: i > 0 ? parts[i - 1] : '' })
    }
    pos += p.length
  }
  return raw
}

/** The clause spans of a message: compound.js's own separator, kept only where a CLAUSE starts (above). Offsets only.
 *  `live` (the board's charts) and `sel` (the click), optional: a place word ("the left one") or "this one" names a chart too. */
export function segmentSpans(message, { live = null, sel = null } = {}) {
  const s = String(message || '')
  const raw = rawSpans(s)
  const b = { live, sel }
  const out = []
  for (let k = 0; k < raw.length; k++) {
    const r = raw[k]
    if (!out.length || startsClause(r.sep, s.slice(raw[k - 1].start, raw[k - 1].end), s.slice(r.start, r.end), b)) out.push({ start: r.start, end: r.end })
    else out[out.length - 1].end = r.end
  }
  return out
}

/**
 * Derived steps (design M1-D7 source 5) for a plan with no step tags: each clause span read by the panel's own step reader
 * (`read(text) → ops`) and each plan op given to the clause whose reading has the same action — the same target or args break a
 * tie (in that order: the target is what T1 judges). An op no clause claims, or one two clauses claim alike, is UNMAPPED (never
 * guessed). → { steps: [{ span, ops }], unmapped }
 */
const someUnread = (steps, but) => steps.some(st => st !== but && !st.reads.length)
const argsAgree = (st, op) => { const j = JSON.stringify(op?.args ?? null); return st.reads.some(r => r?.action === op?.action && JSON.stringify(r.args ?? null) === j) }

export function deriveSteps(message, ops, read, { live = null, sel = null } = {}) {
  const readOf = (span) => { try { return read ? read(slice(message, span)) || [] : [] } catch { return [] } }
  // (AUDIT-2) a JOINED span the panel's own step reader cannot read whole ("add rsi, and tell me what you think …") is read
  // part by part as compound.js cut it: a join keeps a coordinated list one clause, and never hides a clause the reader takes
  const raw = rawSpans(message)
  const steps = segmentSpans(message, { live, sel }).flatMap((span) => {
    const whole = readOf(span)
    const inside = raw.filter(r => r.start >= span.start && r.end <= span.end)
    if (whole.length || inside.length < 2) return [{ span, ops: [], reads: whole }]
    return inside.map(r => ({ span: { start: r.start, end: r.end }, ops: [], reads: readOf(r) }))
  })
  const unmapped = []
  for (const op of ops || []) {
    const by = (pred) => steps.filter(st => st.reads.some(r => r?.action === op?.action && pred(r)))
    // ⛔ the ARGS break a tie first — never the target: the target is what T1 judges, so matching by it would hand a crossed op
    // to the clause whose chart it (wrongly) writes and hide the crossing. The target only breaks a tie the args cannot.
    let hits = by(() => true)
    if (hits.length > 1) { const j = JSON.stringify(op?.args ?? null); const h = by(r => JSON.stringify(r.args ?? null) === j); if (h.length) hits = h }
    if (hits.length > 1) { const h = by(r => r.target && r.target === op.target); if (h.length) hits = h }
    // (NL corpus 11-29) the ONLY clause that reads this action reads it with OTHER args, while another clause read nothing:
    // the op may well be that unread clause's ("hey can you hour for MSFT; switch this to 1w") — never forced onto the reader
    // that disagrees (a false T1 on an ideal plan). It stays unmapped: T3's case, as any plan the steps cannot place.
    if (hits.length === 1 && someUnread(steps, hits[0]) && !argsAgree(hits[0], op)) unmapped.push(op)
    else if (hits.length === 1) hits[0].ops.push(op)
    else unmapped.push(op)
  }
  // (AUDIT-1, 11-29) a clause the panel's own step reader reads as a WRITE that no plan op landed on: counted (content-free) —
  // the dropped-clause ACCOUNTING stays PR2b's model items' job; the ledger row's steps are never made of derived clauses
  const uncoveredWrite = steps.filter(st => !st.ops.length && st.reads.some(r => r?.action && !getCapability(r.action)?.query)).length
  return { steps: steps.map(({ span, ops: o }) => ({ span, ops: o })), unmapped, uncoveredWrite }
}

// (S4) args that hold a CHART-SCOPED id — an indicator instance, a drawing, an edits ref, a pane — are never re-aimed: a card
const CHART_SCOPED_ARGS = ['instance', 'instanceId', 'drawing', 'drawingId', 'id', 'pane', 'paneId', 'edits', 'ref']
const chartScoped = (op) => !!op && (/^[a-z]+:/i.test(String(op.target || '')) || CHART_SCOPED_ARGS.some(k => op.args && op.args[k] != null))
const refsOf = (targets) => new Set((targets || []).filter(t => t.ref && t.method !== 'unresolved').map(t => t.ref))
// (an excluded-all set is JUDGED: it resolves to "no chart", so every write in its step is outside it)
const unresolvedOnly = (targets) => !(targets || []).some(t => (t.ref && t.method !== 'unresolved') || t.excludedAll)

/**
 * T1–T3 over a plan split into steps.
 *   steps      [{ id, span, spanSource, ops, claimed?: [{ quote: Span, ref }] }]   (claimed: PR2b's model items; T2)
 *   ctx        groundSpan's ctx + { disposition: 'apply' | 'propose', instant: bool, labelOf(ref) }
 *   writtenOf  (ops) → Set<chart ref> the ops write (useAgent's chartsWrittenOn)
 *   recheck    (ops) → a T0 rail objection, or null — re-run on remapped ops before an ask is shown (S4)
 * → { verdict: TargetCheck, grounded: Map<stepId, TargetRef[]>, hits: { T1, T2, T3 } }
 */
// a step whose span is the WHOLE message (a whole-message step, an NLM-1 rewrite run whole, a step plan's op): in a message of two
// or more clauses it is no step's own words — T1 never judges it there (it is T3's case: the plan cannot be placed per step)
const WHOLE_SPAN = new Set(['whole', 'rewrite', 'stepPlan'])

// ── FIX A (11-30, AUDIT-1 conditions): THE INSTANT READER'S OWN PER-CLAUSE ITEMS ───────────────────────────────────────────
// The v2 instant reader (NLM-1 D3.3 'clauses', useAgent's rewrite gate) reads a message clause by clause BEFORE anything runs:
// `parts` are its clauses in order and `partOps[i]` the ops IT decided for clause i (readStep on that clause alone). Each
// becomes an item: the clause's span in the member's TYPED words + exactly those ops, so T1 judges each clause's writes
// against that clause's own grounded charts (a crossed reading is caught) and T3 no longer sees one unplaceable whole step.
// ⛔ never built from what was WRITTEN (that would make T1 pass by construction). The span is the typed message's clause
// span (segmentSpans) matched ONE TO ONE, in order, to the reader's clauses — only when the counts agree and every ticker a
// reader clause names is in its span's words; anything else → null (the gate checks the reading as before: one whole step).
const tickersOf = (t) => { try { return tickersIn(t) } catch { return [] } }
export function readerItems(typed, parts, partOps, { live = null, sel = null } = {}) {
  try {
    const msg = String(typed || '')
    if (!Array.isArray(parts) || !Array.isArray(partOps) || parts.length < 2 || parts.length !== partOps.length) return null
    const spans = segmentSpans(msg, { live, sel })
    if (spans.length !== parts.length) return null
    const items = []
    for (let i = 0; i < parts.length; i++) {
      const words = new Set(tickersOf(slice(msg, spans[i])))
      if (!tickersOf(parts[i]).every(t => words.has(t))) return null
      items.push({ span: { start: spans[i].start, end: spans[i].end }, ops: Array.isArray(partOps[i]) ? [...partOps[i]] : [] })
    }
    return items
  } catch { return null }
}

// `enforceT3` (AUDIT S5): T3 is SHADOW-ONLY until PR2b — recorded in `hits`, never part of the verdict (no card, no decline)
export function checkSteps(steps, ctx, { writtenOf, recheck = null, messageSegments = null, enforceT3 = false } = {}) {
  const grounded = new Map()
  const befores = new Map()       // each step's grounding context (the steps before it): T2 grounds its claims in the same one
  const hits = { T1: null, T2: null, T3: null }
  try {
    for (const st of steps || []) {
      const before = new Map(grounded)
      befores.set(st.id, before)
      const g0 = groundSpan(st.span, { ...ctx, before })
      // a step that CREATES a chart (its op's alias, `creates`) is about that new chart: its placeholder ref (method 'created')
      grounded.set(st.id, st.creates && unresolvedOnly(g0) ? [ref('chart', String(st.creates), 'created')] : g0)
    }
    const instant = !!ctx.instant
    const propose = ctx.disposition === 'propose'
    const asCard = (rule, note) => ({ card: { note }, rule })
    const decline = () => ({ decline: 'step-target' })
    // ── T3: a plan writing ≥ 2 charts with an op the steps cannot place (shadow-only until PR2b, S5) ──
    const allOps = (steps || []).flatMap(s => s.ops || [])
    const written = writtenOf ? writtenOf(allOps) : new Set()
    const segments = messageSegments ?? segmentSpans(ctx.message, { live: ctx.live, sel: ctx.sel }).length
    const untagged = (steps || []).some(s => s.ops?.length && (WHOLE_SPAN.has(s.spanSource) || s.unmapped)) && segments >= 2
    if (written.size >= 2 && untagged) hits.T3 = 'card'
    // ── T1: every write on its own step's grounded charts; S8 (iii): every step unresolved → master's behaviour ──
    const judged = (steps || []).filter(s => !unresolvedOnly(grounded.get(s.id)) && !(segments >= 2 && (WHOLE_SPAN.has(s.spanSource) || s.unmapped)))
    let crossed = false
    let outside = false
    const wrong = []                                     // [{ step, op, chart }]
    if (judged.length) {
      for (const s of judged) {
        const mine = refsOf(grounded.get(s.id))
        for (const op of s.ops || []) {
          for (const c of writtenOf ? writtenOf([op]) : []) {
            if (mine.has(c)) continue
            const other = (steps || []).some(t => t.id !== s.id && refsOf(grounded.get(t.id)).has(c))
            if (other) crossed = true; else outside = true              // S8 (i): outside every step → at least a card
            wrong.push({ step: s.id, op, chart: c })
          }
        }
      }
    }
    if (outside) hits.T1 = 'card'
    else if (crossed) {
      // the ONE assignment that satisfies T1: each crossed step grounds to exactly one chart, and its ops are re-aimed there (S4:
      // only plain chart refs; a chart-scoped id → a card). Every T0 rail is re-run on the remapped ops; an objection → a card.
      const single = judged.every(s => refsOf(grounded.get(s.id)).size === 1)
      const plain = wrong.every(w => !chartScoped(w.op))
      // (AUDIT-1, 12-01) the one-click "Apply as I read it" never moves an op OFF a chart the member's words name ONTO a chart its
      // step reaches by the CLICK alone (every grounding of that step is method 'click'): the click is not words, and a re-aim it
      // alone chose is the wrong-chart write this check exists to stop. Such a crossing → a card (the plan as the model made it,
      // for approval), never the remap. A step whose OWN words point at the click ("make this chart weekly") chose it in words: not
      // the click alone (stepTargets.test "click-agree crossed" stays asked).
      const wordNamed = (() => { try { return chartsNamedBy(changeWordsOf(String(ctx.message || '')), Array.isArray(ctx.live) ? ctx.live : [], ctx.sel || null) } catch { return new Set() } })()
      const stepById = new Map((steps || []).map(s => [s.id, s]))
      const clickOnly = (id) => {
        const g = (grounded.get(id) || []).filter(t => t.ref && t.method !== 'unresolved')
        const st = stepById.get(id)
        return g.length > 0 && g.every(t => t.method === 'click') && !(st?.span && pointsAtClick(slice(ctx.message, st.span)))
      }
      const clickMove = wrong.some(w => clickOnly(w.step) && w.chart !== ctx.sel && wordNamed.has(w.chart))
      if (clickMove) hits.clickMove = true
      if (single && plain && !clickMove) {
        const remap = (steps || []).flatMap(s => {
          const g = [...refsOf(grounded.get(s.id))][0]
          return (s.ops || []).map(op => (wrong.some(w => w.op === op) && g ? { ...op, target: g } : op))
        })
        const objection = recheck ? (() => { try { return recheck(remap) } catch { return 'failed' } })() : null
        hits.T1 = objection ? 'card' : 'ask'
        if (!objection) hits.remap = remap
      } else hits.T1 = 'card'
    }
    // ── T2: a target the model CLAIMED must be what its quote grounds to (PR2b supplies `claimed`) ──
    // (NL corpus 11-29, finding 1) the claim is grounded in its STEP's context — the steps before it, so "it" / "that one"
    // reach their antecedent as the step's own words did — and a claim whose words still ground to no chart is NOT judged
    // (S8 ii: unresolved is never a hit). It used to be grounded alone, so every pronoun claim carded, honest or not.
    for (const s of steps || []) {
      for (const cl of s.claimed || []) {
        const g = refsOf(groundSpan(cl.quote, { ...ctx, before: befores.get(s.id) || new Map() }))
        if (g.size && !g.has(cl.ref)) hits.T2 = 'ask'
      }
    }
    // ── instant coverage (NL corpus 11-29, deixis#60): an INSTANT reading of a message of two or more clauses that writes a chart,
    // while a clause POINTS at a chart (names it, or "this" with a click) the reading never writes — that clause was not served
    // (v2: "make TSLA 60m, also swtich this to 1M" wrote TSLA alone, with the other clause's value). Instant paths never ask:
    // the message goes to the model (decline). A chart the message EXCLUDES is not pointed at (changeWordsOf drops "…but leave
    // TSLA alone" before naming — the exclusion rows pin it); a reading that writes nothing (a lookup) is never judged here.
    // ONLY a single reading of the WHOLE message (spanSource 'whole'): one step of an NLM-1 multi-step reading (`rewrite`, run
    // step by step by runCompound) is checked with that step's ops alone — the other clauses are its siblings', not unserved.
    // (fix A) the instant reader's per-clause items of a WHOLE reading ('reader': every clause's ops present) are one reading too;
    // one step of it at run time ('readerStep') is not — the other clauses are its siblings', as with 'rewrite'
    const oneReading = (steps || []).length > 0 && ((steps || []).every(s => s.spanSource === 'whole') || (steps || []).every(s => s.spanSource === 'reader'))
    if (instant && oneReading && !hits.T1 && segments >= 2 && written.size) {
      const msg = String(ctx.message || '')
      const live = Array.isArray(ctx.live) ? ctx.live : []
      const uncovered = segmentSpans(msg, { live, sel: ctx.sel }).some((seg) => {
        const text = slice(msg, seg)
        const named = chartsNamedBy(changeWordsOf(text), live, ctx.sel || null)
        const pointed = named.size ? [...named] : (ctx.sel && pointsAtClick(text) && !wordsNameASet(text) ? [ctx.sel] : [])
        return pointed.length > 0 && !pointed.some(r => written.has(r))
      })
      if (uncovered) hits.T1 = 'uncovered'
    }
    const methods = Object.fromEntries([...grounded].map(([k, v]) => [k, v.map(t => t.method)]))
    const label = (r) => (typeof ctx.labelOf === 'function' ? ctx.labelOf(r) : r) || 'a chart'
    let verdict = { ok: true, methods }
    const t3 = enforceT3 ? hits.T3 : null
    const any = hits.T1 || hits.T2 || t3
    if (any && instant) verdict = decline()            // an instant path never asks: the message goes to the model as v1 sends it
    else if (hits.T1 === 'card' || hits.T2 === 'card' || t3 === 'card') {
      verdict = asCard(hits.T1 === 'card' ? 'T1' : hits.T2 === 'card' ? 'T2' : 'T3', 'Each part of this plan names the chart it is for — check them before it runs.')
    } else if (hits.T1 === 'ask' || hits.T2 === 'ask') {
      const lines = (steps || []).map(s => {
        const g = [...refsOf(grounded.get(s.id))]
        return { ref: s.id, label: `“${slice(ctx.message, s.span)}” → ${g.map(label).join(', ') || 'no chart'}` }
      })
      const ask = { text: 'I read each part of your request as being about these charts:', choices: [{ ref: 'steps:apply', label: 'Apply as I read it', ops: hits.remap || [] }, { ref: 'steps:cancel', label: 'Cancel', ops: [] }], lines }
      verdict = propose ? asCard(hits.T1 === 'ask' ? 'T1' : 'T2', lines.map(l => l.label).join(' · ')) : { ask, rule: hits.T1 === 'ask' ? 'T1' : 'T2' }
    }
    return { verdict, grounded, hits: { T1: hits.T1, T2: hits.T2, T3: hits.T3 } }
  } catch {
    return { verdict: { card: { note: 'I could not check which chart each part is for.' }, rule: 'T1' }, grounded, hits: { T1: 'error', T2: null, T3: null }, failed: true }
  }
}

/** The EXISTING charts a list of ops writes (useAgent's chartsWrittenOn, here for the ledger): an op on a chart a step is about
 *  to create has none yet. Never throws. */
export function writtenOn(host, ops) {
  const out = new Set()
  for (const o of ops || []) {
    try {
      const cap = getCapability(o?.action)
      const k = cap && !cap.query ? getTargetKind(cap.target) : null
      const snap = k ? (k.list(host) || []).find(x => x.ref === o.target) : null
      const c = snap ? chartRefOf(k, snap) : null
      if (c) out.add(c)
    } catch { /* not a chart write */ }
  }
  return out
}
