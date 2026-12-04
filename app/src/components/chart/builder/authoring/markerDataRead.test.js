// ⭐⭐ (2026-12-03, frontier F024) A MARKER ON AN OUTPUT THAT READS UCT DATA IS JUDGED ON THE VOUCHED DEFINITION.
//
// The formula lane answered "earnings reaction day markers, green if it closed up, label the % move" with the right
// rule: the session the report-day read moves, its close against the prior close, a triangle coloured by the sign. The
// dock refused it ("`EV-FRD-D0` is the name UCT gives a financial read inside its engine, not a symbol"), because the
// marker verdict ran on the definition BEFORE its data reads were stamped (`stampFormulaDataReads`), so the read was not
// vouched and fell through to the engine-spelling refusal. The repair then drifted to a script that measured
// open-to-close and missed the earnings gap. The vouch now comes before every verdict on the result.
import { describe, it, expect } from 'vitest'
import { applyPatch } from './applyPatch'

const S = (name) => ({ type: 'series', name })
const N = (value) => ({ type: 'num', value })
const O = (name, ...args) => ({ type: 'op', name, args })
const back = (x) => ({ type: 'offset', value: 1, args: [x] })
const read = (ticker) => ({ type: 'sym', value: ticker, args: [S('close')] })
const env = (ops) => ({ contract: 'uct.authoring.patch/1', baseRevision: 0, assumptions: [], ops })
const ctx = { gateCtx: { tf: 'D', symbol: 'NVDA' } }

/** The patch F024's formula lane wrote, in its shape: a new report known, and the close against the prior close. */
const reaction = (ticker) => {
  const known = O('!=', read(ticker), back(read(ticker)))
  return env([
    { op: 'create', name: 'Earnings Reaction Days', placement: 'price', primary: 'reactUp', outputs: [
      { key: 'reactUp', label: 'Earnings day up', tree: O('&&', known, O('>', S('close'), back(S('close')))) },
      { key: 'reactDown', label: 'Earnings day down', tree: O('&&', known, O('<', S('close'), back(S('close')))) },
      { key: 'pctMove', label: '% move', tree: { type: 'call', name: 'roc', args: [S('close'), N(1)] } }] },
    { op: 'set_marker', output: 'reactUp', shape: 'arrowUp', position: 'belowBar', color: '#089981', textFrom: 'pctMove' },
    { op: 'set_marker', output: 'reactDown', shape: 'arrowDown', position: 'aboveBar', color: '#F23645', textFrom: 'pctMove' },
  ])
}

describe('a marker over a UCT data read', () => {
  it('⭐ is applied: the read is vouched before the marker is judged, and the definition carries the vouch', () => {
    const r = applyPatch(null, reaction('EV-FRD-D0'), ctx)
    expect(r.status, JSON.stringify(r.errors)).toBe('applied')
    expect(r.definition.meta.formulaDataReads).toEqual(['EV-FRD-D0'])
    expect(r.definition.plots.find((p) => p.key === 'reactUp').marker).toMatchObject({ shape: 'arrowUp', textFrom: 'pctMove' })
  })
  it('⛔ CONTROL: an engine spelling outside the vocabulary is still refused by name (the vouch admits only reads)', () => {
    const r = applyPatch(null, reaction('EV-FZZ-Q0'), ctx)
    expect(r.status).toBe('refused')
    expect(JSON.stringify(r.errors)).toMatch(/not a symbol|spelling/)
  })
})
