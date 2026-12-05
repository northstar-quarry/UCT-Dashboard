// ⛔ EXCLUDE-SYMBOL GATE: a SYMBOL the member's words set aside ("chart ZQC, ZQE and ZQF but not ZQD", "make it SPY, not ZQD",
// "add ZQC and ZQE to my list, not ZQD") is never written, whatever the model plans. The model may still name it (it misread the
// words, or it never saw them whole), so UCT holds the exclusion, for EVERY op that writes a symbol — useAgent.execute runs this on
// every path (instant, model, a resumed question, an approved card, a follow-up), right after #988's excluded-CHART gate:
//   before any card: an excluded symbol is DROPPED from the plan (an apply that loses part is only PROPOSED; nothing left → said,
//     nothing changed); a symbol named after a negation that the reading can't place is ASKED about, nothing written
//   at Apply: the approved card is re-checked against the words it was PROPOSED from (#988's refWords) — should it ever carry an
//     excluded symbol, nothing of it runs
// The READING is chartRail's symbolsSetAside (the list right after an exclusion cue — spatialCheck's XO_PREFIX, or not / neither /
// nor) and symbolsNearExclusion (the backstop: asked, never guessed). WHICH args carry a symbol comes from the manifest (below).
// Member-facing only: the "Left out …" line and the ask are pushed to the member; the model-bound records never name the symbol.
import { getCapability, SYMBOLS } from './capabilities'
import { excludedCharts } from './spatialCheck'
import { symbolsSetAside, symbolsNearExclusion, exclusionTails, symbolToken } from './chartRail'

const up = (s) => String(s || '').trim().toUpperCase()
const andList = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`)

// ── WHICH ARGS CARRY A SYMBOL — from the manifest, never a list of actions ──
// (1) an arg NAMED as a symbol (symbol / symbols / ticker / tickers) whose schema takes a string or a list of strings;
// (2) an arg the capability types as a ticker list (`inputs: { <arg>: SYMBOLS }` — compose's typed references);
// (3) the capability's own `symbolArgs: { <arg>: role }` for a symbol arg named otherwise (chart.compare's `add` / `remove`), or to
//     give an arg its ROLE: 'writes' (the default: the op writes that symbol — gated) or 'keeps' (the op KEEPS exactly the symbols
//     named, removing the rest — watchlist.keepOnly: the member's "everything except X" IS its argument, so it is never dropped).
// The census (agentExcludeSymbolCensus.test.js) walks every registered capability: an arg UCT looks a ticker up for, or named as a
// symbol, that this does not cover fails it.
const VOCAB = /^(?:symbols?|tickers?)$/
const types = (s) => (Array.isArray(s?.type) ? s.type : [s?.type])
const takesString = (s) => !!s && types(s).includes('string')
const takesStrings = (s) => !!s && types(s).includes('array') && takesString(s.items)
const carries = (s) => !!s && (takesString(s) || takesStrings(s) || [...(s.anyOf || []), ...(s.oneOf || [])].some(carries))
export const SYMBOL_ROLES = ['writes', 'keeps']
/** → { <arg>: 'writes' | 'keeps' } for a capability that WRITES (a query writes nothing: {}). */
export function symbolArgsOf(cap) {
  if (!cap || cap.query) return {}
  const out = {}
  for (const [k, s] of Object.entries(cap.args?.properties || {})) if (VOCAB.test(k) && carries(s)) out[k] = 'writes'
  for (const [k, t] of Object.entries(cap.inputs || {})) if (t === SYMBOLS || (Array.isArray(t) && t.includes(SYMBOLS))) out[k] = 'writes'
  for (const [k, role] of Object.entries(cap.symbolArgs || {})) out[k] = SYMBOL_ROLES.includes(role) ? role : 'writes'
  return out
}
// the symbols an arg's value WRITES: a ticker or a list of tickers (a reference {from, top} is resolved later — compose — and read there)
const valuesOf = (v) => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.filter(x => typeof x === 'string') : [])
const wordsOf = (words) => (Array.isArray(words) ? words : [words]).filter(t => typeof t === 'string' && t.trim())

/** The symbols this plan writes (upper case, in order, once each). */
export function writtenSymbols(ops) {
  const out = []
  for (const o of ops || []) {
    const roles = symbolArgsOf(getCapability(o?.action))
    for (const [k, role] of Object.entries(roles)) if (role === 'writes') for (const v of valuesOf(o?.args?.[k])) { const S = up(v); if (S && !out.includes(S)) out.push(S) }
  }
  return out
}

// ⛔ BACKSTOP, whatever the reader made of the words: for a cue the precise readers resolved NOTHING for — no symbol set aside, no chart
// excluded — a symbol the plan writes, named ANYWHERE in the cue's WHOLE tail (to the end of the message, in any case, past any break
// or filler: "except the big old ZQF chart", "except um... ZQF"), is ASKED, never written silently. A cue a reader resolved keeps its
// reading: "replace every chart except the top-right one with AMD" excludes a chart, and AMD is the replacement, never asked about.
// (A chart left out of a quantified set — chartRail's `charts` — resolves the cue too. A symbol set aside counts when the plan writes it or it is typed as a ticker — capitals or "$" — never a filler the list read, as in
// "except um; ZQF". A chart excluded: #988's reader places the cue's object on a stand-in 3×3 board of blank charts — a position or
// an order, never a symbol.) Any mark right after a word, bar a hyphen, is spaced off first, so "except;" / "not!" / "except.ZQ" are
// read as the cue; "BRK .B" is read whole again.
const GRID = Array.from({ length: 9 }, (_, i) => ({ ref: `cell:${i}`, label: `Chart (c${i})`, symbol: '', tf: '', cell: { x: (i % 3) * 4, y: Math.floor(i / 3) * 4, w: 4, h: 4 } }))
// (the object as said, and its head before a replacement or an aside — "the top-right chart| with AMD - like, now")
const chartExcluded = (object) => [object, object.split(/\s+(?:with|to|into|for)\s|\s*[,–—]|\s-\s/i)[0]].some(o =>
  [...(readSafely(() => excludedCharts(`except ${o}`, GRID)) || [])].some(r => String(r).startsWith('cell:')))
const namedInExclusion = (t, plan) => {
  const ticker = (S, tail) => plan.includes(S) || new RegExp(`(?:^|[^\\w.$])\\$?${S.replace(/\./g, '\\.')}(?![\\w.])`).test(tail)
  return exclusionTails(t.replace(/(\w)(?=[^\w\s$'’-])/g, '$1 '), plan).filter(({ tail, object, aside, charts }) => !aside.some(S => ticker(S, tail)) && !charts.length && !chartExcluded(object))
    .flatMap(({ tail }) => [...tail.matchAll(/\$?[A-Za-z][A-Za-z0-9]*(?: ?\.[A-Za-z0-9]{1,2}(?![A-Za-z0-9]))?/g)].map(w => symbolToken(w[0].replace(' ', ''), plan)))
}

/**
 * The plan with every symbol the words set aside taken out. `words`: the words the gate reads (a string or the turn's / a card's
 * list). → { ops, dropped: [symbols left out], unread: [symbols this plan writes that are named after a negation the reading can't
 * place — ASK] }. Pure; nothing about anything but the member's own words and the plan's own symbols. `plan` (optional): the symbols
 * the WHOLE plan writes, when `ops` is only part of it (excludedFromResolved) — the reader's "a capitalised cue the plan writes is its
 * ticker" reads the whole plan, never one op's share of it.
 */
export function excludedSymbolPlan(ops, words, plan = null) {
  const said = wordsOf(words)
  const res = { ops: ops || [], dropped: [], unread: [] }
  const written = writtenSymbols(ops)
  if (!said.length || !written.length) return res
  const asideNow = new Set(said.flatMap(t => [...symbolsSetAside(t, plan || written)]))
  const near = new Set(said.flatMap(t => [...symbolsNearExclusion(t, plan || written)]))
  const aside = (S) => asideNow.has(S)
  const inside = new Set(said.flatMap(t => namedInExclusion(t, plan || written)))
  const unread = written.filter(S => (near.has(S) || inside.has(S)) && !aside(S))
  if (unread.length) return { ...res, unread }
  const dropped = []
  const out = []
  for (const o of ops || []) {
    const roles = symbolArgsOf(getCapability(o?.action))
    let op = o
    let gone = false
    for (const [k, role] of Object.entries(roles)) {
      if (role !== 'writes') continue
      const v = op?.args?.[k]
      if (typeof v === 'string') {
        if (v.trim() && aside(up(v))) { dropped.push(up(v)); gone = true; break }
      } else if (Array.isArray(v)) {
        const keep = v.filter(x => !(typeof x === 'string' && x.trim() && aside(up(x))))
        if (keep.length === v.length) continue
        for (const x of v) if (!keep.includes(x)) dropped.push(up(x))
        if (!keep.length) { gone = true; break }
        op = { ...op, args: { ...op.args, [k]: keep } }
      }
    }
    if (!gone) out.push(op)
  }
  return dropped.length ? { ops: out, dropped: [...new Set(dropped)], unread: [] } : res
}

// ── what the member sees (never model-bound) ──
export const setAsideLine = (syms) => `Left out ${andList(syms)}, as you asked.`
export const setAsideNothingLeft = (syms) => `${setAsideLine(syms)} That leaves nothing to change, so I didn't change anything.`
export const setAsideAsk = (ts) => `I didn't change anything: I couldn't tell whether you want ${andList(ts)} left out. Say it as “except ${andList(ts)}” and I'll leave ${ts.length > 1 ? 'them' : 'it'} out.`
// ── what is RECORDED (model-bound: the history the model reads) — never a symbol ──
export const SET_ASIDE_ASKED = 'I asked which symbols to leave out; nothing was changed.'
export const SET_ASIDE_NOTHING_LEFT = 'The symbols left out leave nothing to change; nothing was changed.'
export const SET_ASIDE_APPLY = 'it includes a symbol your request sets aside'
// ⛔ FAIL CLOSED: the reading could not run (it threw) — nothing is written; the member is told, the record is generic
export const SET_ASIDE_UNREAD = "I didn't change anything: I couldn't check which symbols you asked me to leave out. Please ask again."
/** Run a gate reading; null when it throws (the caller then writes nothing). */
export const readSafely = (fn) => { try { return fn() } catch { return null } }
// (a reference-fed write: how many of its results remain — said on the card and before the write)
export const setAsideLeaves = (syms, kept, total) => `${setAsideLine(syms)} That leaves ${kept} of the ${total}.`
export const setAsideNoneLeft = (syms) => `${setAsideLine(syms)} That leaves nothing from those results to use, so I didn't create or change anything.`

/**
 * (exclude-symbol × references) the ops a source fed — their symbols RESOLVED (`fed(op)` true) — with the member's set-aside symbols
 * taken out, read by the same reader as every other write. → { ops (all of `ops`, in order, a fed op narrowed or gone), dropped,
 * unread, kept, total } — `kept` / `total` count the fed symbols only.
 */
export function excludedFromResolved(ops, words, fed) {
  const fedOps = (ops || []).filter(fed)
  const plan = writtenSymbols(ops)
  const sx = excludedSymbolPlan(fedOps, words, plan)
  const total = writtenSymbols(fedOps).length
  if (sx.unread.length || !sx.dropped.length) return { ops: ops || [], dropped: [], unread: sx.unread, kept: total, total }
  const out = []
  for (const o of ops || []) {
    if (!fed(o)) { out.push(o); continue }
    const one = excludedSymbolPlan([o], words, plan)
    out.push(...one.ops)
  }
  return { ops: out, dropped: sx.dropped, unread: [], kept: writtenSymbols(out.filter(fed)).length, total }
}
