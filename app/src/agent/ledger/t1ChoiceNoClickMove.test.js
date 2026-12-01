// AUDIT-1 (12-01) — T1's one-click "Apply as I read it" never moves an op OFF a chart the words name ONTO a chart its step reaches
// by the CLICK alone. The old bug (before the elided-object grounding): "Add a 20 EMA to SPY and switch to the 1-hour timeframe."
// with NVDA clicked grounded the 2nd clause to the click, and the T1 ask offered to re-aim the (correct, SPY) op onto NVDA. The same
// shape survives where a clause legitimately grounds to the click — a NEW SENTENCE ("…SPY. Switch to …") — so it is generated
// here over every plain op pair × every sentence break, plus the exact old-bug shape with the grounding forced to the click.
// Pure: checkSteps with a fixture board (writtenOf = the op's target).
import { describe, it, expect } from 'vitest'
import { checkSteps, segmentSpans } from './stepTargets'

const LIVE = [{ ref: 'cS', label: 'Chart (SPY)', symbol: 'SPY', position: 'left' }, { ref: 'cN', label: 'Chart (NVDA)', symbol: 'NVDA', position: 'right' }]
// plain chart ops only (a chart-scoped op is carded by S4 already)
const OPS = {
  timeframe: { at: (X) => `switch ${X} to the 1-hour timeframe`, bare: 'switch to the 1-hour timeframe', op: (t) => ({ action: 'chart.setTimeframe', target: t, args: { timeframe: '60' } }) },
  bars: { at: (X) => `switch ${X} to bars`, bare: 'switch to bars', op: (t) => ({ action: 'chart.setType', target: t, args: { type: 'bars' } }) },
  log: { at: (X) => `put ${X} on a log scale`, bare: 'put on a log scale', op: (t) => ({ action: 'chart.setScale', target: t, args: { scale: 'log' } }) },
}
const NAMES = Object.keys(OPS)
const PAIRS = NAMES.flatMap(a => NAMES.filter(b => b !== a).map(b => [a, b]))
const BREAKS = ['. ', '? ', '! ', '.\n']
const cap = (s) => s[0].toUpperCase() + s.slice(1)
const writtenOf = (ops) => new Set((ops || []).map(o => o.target).filter(t => LIVE.some(c => c.ref === t)))
const run = (message, ops, sel = 'cN') => {
  const spans = segmentSpans(message, { live: LIVE, sel })
  const steps = spans.map((span, i) => ({ id: `s${i + 1}`, span, spanSource: 'compound', ops: ops[i] || [] }))
  return checkSteps(steps, { message, live: LIVE, sel, disposition: 'apply', labelOf: (r) => LIVE.find(c => c.ref === r)?.label }, { writtenOf })
}
// what the T1 apply choice would write, if one is offered
const applyOps = (verdict) => verdict?.ask?.choices?.find(c => c.ref === 'steps:apply')?.ops || []

describe('T1 apply choice — never a move onto the click alone, off a chart the words name', () => {
  it.each(PAIRS.flatMap(([a, b]) => BREAKS.map(br => [a, br, b])))('"%s SPY" + %j + "%s" (NVDA clicked), the model writes both on SPY → a card, no "Apply as I read it" onto NVDA', (a, br, b) => {
    const m = `${cap(OPS[a].at('SPY'))}${br}${cap(OPS[b].bare)}.`
    const r = run(m, [[OPS[a].op('cS')], [OPS[b].op('cS')]])
    expect(r.grounded.get('s2').map(t => t.method)).toEqual(['click'])      // the 2nd sentence stands alone: the click
    expect(r.hits.T1).toBe('card')
    expect(r.verdict.ask).toBeUndefined()
    expect(applyOps(r.verdict).some(o => o.target === 'cN')).toBe(false)
    expect(r.verdict.card).toBeTruthy()
  })
  // the exact old-bug shape, grounding FORCED to the click (a click-entry step: span null → the click), op on the word-named SPY
  it.each(PAIRS)('old-bug shape: "%s SPY …" step + a click-grounded step carrying a "%s" op on SPY → a card, never re-aimed onto NVDA', (a, b) => {
    const m = `${OPS[a].at('SPY')} and ${OPS[b].bare}`
    const steps = [{ id: 's1', span: { start: 0, end: OPS[a].at('SPY').length }, spanSource: 'compound', ops: [OPS[a].op('cS')] },
      { id: 's2', span: null, spanSource: 'click', ops: [OPS[b].op('cS')] }]
    const r = checkSteps(steps, { message: m, live: LIVE, sel: 'cN', disposition: 'apply' }, { writtenOf })
    expect(r.grounded.get('s2').map(t => t.method)).toEqual(['click'])
    expect(r.hits.T1).toBe('card')
    expect(applyOps(r.verdict).some(o => o.target === 'cN')).toBe(false)
  })
  // CONTROL: a crossing the WORDS settle on both sides is still ASKED with the re-aim (the t1Choice behaviour, unchanged)
  it.each(PAIRS)('control: "%s SPY and %s NVDA" crossed by the model → asked, "Apply as I read it" re-aims each op to its named chart', (a, b) => {
    const m = `${OPS[a].at('SPY')} and ${OPS[b].at('NVDA')}`
    const r = run(m, [[OPS[a].op('cN')], [OPS[b].op('cS')]], null)
    expect(r.hits.T1).toBe('ask')
    expect(applyOps(r.verdict).map(o => o.target)).toEqual(['cS', 'cN'])
  })
  // CONTROL: the click as a step's own target with nothing named elsewhere is not "off a chart the words name"
  it.each(PAIRS)('control: "%s and %s" with NVDA clicked, no chart named, ops on NVDA → ok (no card)', (a, b) => {
    const m = `${OPS[a].bare} and ${OPS[b].bare}`
    const r = run(m, [[OPS[a].op('cN')], [OPS[b].op('cN')]])
    expect(r.verdict.ok).toBe(true)
  })
  // (AUDIT-2 J4) the refusal is ONLY for a move OFF a chart the WORDS name. A chart a step reaches by a SET (here "all charts except
  // NVDA" on a two-chart board → the set {SPY}: SPY is never named) is not word-named, so a click-only step's op crossed onto it is
  // still ASKED, and "Apply as I read it" re-aims it onto the click — as before the refusal. Reachable: a new sentence stands alone.
  it.each(PAIRS.flatMap(([a, b]) => BREAKS.map(br => [a, br, b])))('J4: "%s all charts except NVDA" + %j + "%s" (NVDA clicked), the 2nd op on SPY (set-grounded, not named) → asked, re-aimed onto the click', (a, br, b) => {
    const m = `${cap(OPS[a].at("all charts except NVDA"))}${br}${cap(OPS[b].bare)}.`
    const r = run(m, [[OPS[a].op("cS")], [OPS[b].op("cS")]])
    expect(r.grounded.get("s1").map(t => `${t.method}:${t.ref}`)).toEqual(["set:cS"])
    expect(r.grounded.get("s2").map(t => `${t.method}:${t.ref}`)).toEqual(["click:cN"])
    expect(r.hits.T1).toBe("ask")
    expect(r.verdict.ask.choices.find(c => c.ref === "steps:apply")?.label).toBe("Apply as I read it")
    expect(applyOps(r.verdict).map(o => o.target)).toEqual(["cS", "cN"])
  })
})
