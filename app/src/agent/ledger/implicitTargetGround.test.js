// IMPLICIT CHART TARGET — the grounding (pure; the panel family is implicitTargetFamily.test.jsx). Which chart a clause is about
// when its words name none: a clause with its object ELIDED after a clause that names a chart continues that chart (as a pronoun
// takes the step before it) — it outranks the click; a clause standing alone is the click; a pointer ("here", "this", "that", "the
// selected chart", a chart word) is never an elided object. GENERATED over every op / op pair from per-op fragments.
import { describe, it, expect } from 'vitest'
import { groundSpan } from './stepTargets'

const FRAG = {
  timeframe: { bare: 'switch to the 1-hour timeframe', at: (X) => `switch ${X} to the 1-hour timeframe` },
  ema: { bare: 'add a 20 EMA', at: (X) => `add a 20 EMA to ${X}` },
  bars: { bare: 'switch to bars', at: (X) => `switch ${X} to bars` },
  log: { bare: 'put on a log scale', at: (X) => `put ${X} on a log scale` },
}
const OPNAMES = Object.keys(FRAG)
const PAIRS = OPNAMES.flatMap(a => OPNAMES.filter(b => b !== a).map(b => [a, b]))   // all 12 ordered pairs

const LIVE = [{ ref: 'cS', label: 'Chart (SPY)', symbol: 'SPY', position: 'left' }, { ref: 'cN', label: 'Chart (NVDA)', symbol: 'NVDA', position: 'right' }]
const spanOf = (msg, words) => { const i = msg.lastIndexOf(words); return { start: i, end: i + words.length } }
const gr = (msg, words, extra = {}) => groundSpan(spanOf(msg, words), { message: msg, live: LIVE, ...extra }).map(t => `${t.method}:${t.ref}`)
describe('implicit chart target — groundSpan, generated over the ops', () => {
  it.each(PAIRS)('"%s SPY and %s": the elided 2nd clause is SPY\'s (pronoun), with or without a click; the 1st alone is the click', (a, b) => {
    const m = `${FRAG[a].at('SPY')} and ${FRAG[b].bare}`
    expect(gr(m, FRAG[b].bare, { sel: 'cN' })).toEqual(['pronoun:cS'])
    expect(gr(m, FRAG[b].bare)).toEqual(['pronoun:cS'])
    const bare = `${FRAG[a].bare} and ${FRAG[b].bare}`
    expect(gr(bare, FRAG[a].bare, { sel: 'cN' })).toEqual(['click:cN'])
    expect(gr(bare, FRAG[b].bare, { sel: 'cN' })).toEqual(['pronoun:cN'])    // continues the click
    expect(gr(bare, FRAG[b].bare)).toEqual(['unresolved:null'])              // nothing to continue, nothing clicked: never a guess
  })
  it.each(OPNAMES)('"%s" on both charts, then a bare clause: the set carries over', (k) => {
    const other = OPNAMES.find(x => x !== k)
    const m = `${FRAG[k].at('both charts')} and ${FRAG[other].bare}`
    expect(gr(m, FRAG[other].bare, { sel: 'cN' }).sort()).toEqual(['set:cN', 'set:cS'])
  })
  // a pointer is never an elided object: "here", "this", "that", "the selected chart", a chart word — the chain as before
  it.each(OPNAMES.flatMap(k => ['and do the same here', 'and do that too', 'and the selected chart too', 'and on this one as well', 'and the other chart too'].map(t => [k, t])))(
    '"%s SPY, %s" (no click): the tail is NOT continued from SPY', (k, tail) => {
      const m = `${FRAG[k].at('SPY')}, ${tail}`
      expect(gr(m, tail)).not.toEqual(['pronoun:cS'])
    })
  it.each(OPNAMES)('(f) NVDA clicked, "%s" naming SPY → named SPY', (k) => {
    expect(gr(FRAG[k].at('SPY'), FRAG[k].at('SPY'), { sel: 'cN' })).toEqual(['named:cS'])
  })
})

// ── (AUDIT-1, 12-01) the elided object is inherited only WITHIN a sentence: a clause joined by "and" / "then" / "," / ";" ──
// Across a sentence break (". " "? " "! " or a line break) the clause stands alone — master's chain: the click, else the only
// chart, else unresolved. Generated: every op pair × every join of each kind; the first clause names SPY (a request, or a question).
const JOINS = [' and ', ', ', ', then ', ' then ', '; ', ' and then ', ', and ']
const BREAKS = ['. ', '? ', '! ', '.\n', '\n', '!\n']
const cap = (s) => s[0].toUpperCase() + s.slice(1)
const FIRSTS = (a) => [FRAG[a].at('SPY'), "what's SPY doing"]
describe('implicit chart target — inherited within a sentence only', () => {
  it('the separator sets are of both kinds', () => { expect(JOINS.length).toBeGreaterThan(5); expect(BREAKS.length).toBeGreaterThan(5) })
  it.each(PAIRS.flatMap(([a, b]) => JOINS.map(j => [a, j, b])))('"%s SPY" + %j + "%s": joined in one sentence → SPY (with or without a click)', (a, j, b) => {
    const m = `${FRAG[a].at('SPY')}${j}${FRAG[b].bare}`
    expect(gr(m, FRAG[b].bare, { sel: 'cN' })).toEqual(['pronoun:cS'])
    expect(gr(m, FRAG[b].bare)).toEqual(['pronoun:cS'])
  })
  it.each(PAIRS.flatMap(([a, b]) => BREAKS.flatMap(br => FIRSTS(a).map(f => [f, br, b]))))('"%s" + %j + "%s": a NEW sentence → master\'s chain (click / only / unresolved), never SPY', (first, br, b) => {
    const m = `${cap(first)}${br}${cap(FRAG[b].bare)}.`
    const w = `${cap(FRAG[b].bare)}.`
    expect(gr(m, w, { sel: 'cN' })).toEqual(['click:cN'])
    expect(gr(m, w)).toEqual(['unresolved:null'])
    expect(groundSpan(spanOf(m, w), { message: m, live: [LIVE[1]] }).map(t => `${t.method}:${t.ref}`)).toEqual(['only:cN'])
  })
  // (AUDIT-1 mutant survivor, 12-01) a break FOLLOWED by a join word is still a break: the join word must be read as part
  // of the join (never as the clause), else "What's SPY doing? Then switch to weekly." would inherit SPY across the "?".
  const BREAK_JOINS = ['. Then ', '? then ', '! And then ', '? And ', '.\nThen ', '. and ', '!\nand then ']
  it('every break+join separator holds a break AND a join word', () => {
    for (const s of BREAK_JOINS) { expect(s).toMatch(/[.!?\n]/); expect(s).toMatch(/\b(?:and|then)\b/i) }
  })
  it.each(PAIRS.flatMap(([a, b]) => BREAK_JOINS.flatMap(bj => FIRSTS(a).map(f => [f, bj, b]))))('"%s" + %j + "%s": a break then a join word → still a NEW sentence, never SPY', (first, bj, b) => {
    const m = `${cap(first)}${bj}${FRAG[b].bare}.`
    const w = `${FRAG[b].bare}.`
    expect(gr(m, w, { sel: 'cN' })).toEqual(['click:cN'])
    expect(gr(m, w)).toEqual(['unresolved:null'])
    expect(groundSpan(spanOf(m, w), { message: m, live: [LIVE[1]] }).map(t => `${t.method}:${t.ref}`)).toEqual(['only:cN'])
  })
  it("the named survivor: \"What's SPY doing? Then switch to weekly.\" (NVDA clicked) is the click, never SPY", () => {
    expect(gr("What's SPY doing? Then switch to weekly.", 'switch to weekly.', { sel: 'cN' })).toEqual(['click:cN'])
    expect(gr("Add a 20 EMA to SPY. And then switch to weekly.", 'switch to weekly.', { sel: 'cN' })).toEqual(['click:cN'])
  })
  it("the AUDIT-1 pair: \"What's SPY doing? Switch to weekly.\" (NVDA clicked) is the click; \"Add a 20 EMA to SPY and switch to the 1-hour timeframe.\" is SPY", () => {
    expect(gr("What's SPY doing? Switch to weekly.", 'Switch to weekly.', { sel: 'cN' })).toEqual(['click:cN'])
    expect(gr('Add a 20 EMA to SPY and switch to the 1-hour timeframe.', 'switch to the 1-hour timeframe.', { sel: 'cN' })).toEqual(['pronoun:cS'])
  })
})
