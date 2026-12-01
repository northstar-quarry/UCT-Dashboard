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
