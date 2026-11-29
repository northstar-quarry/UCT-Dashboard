// app/src/components/chart/builder/authoring/formulaDataReadsGate.test.js
//
// ⭐⭐ E106 (2026-11-28) — THE BROWSER'S PATCH GATE AND THE FORMULA DATA VOCABULARY. A `sym` of a vocabulary ticker
// (`engine/ast/formulaDataReads.json`) is a DATA read: admitted as its value (`close`) on a chart timeframe it is served
// on, read back in its own words, kept out of the other-symbol bound, and stamped on the definition (the vouch the host
// bind reads, `otherSymbols.js::formulaDataReadsOf`). Anything else keeps the refusal it had.
import { describe, it, expect } from 'vitest'
import { applyPatch, gateTree, stampFormulaDataReads } from './applyPatch'
import { FORMULA_DATA_READS } from '../../engine/ast/parse.js'

const S = (name) => ({ type: 'series', name })
const O = (name, ...args) => ({ type: 'op', name, args })
const DATA = (ticker, child = S('close')) => ({ type: 'sym', value: ticker, args: [child] })
const codeOf = (fn) => { try { fn(); return null } catch (e) { return e && e.code } }
// price over the latest trailing-twelve-month diluted EPS: a P/E line
const PE = O('/', S('close'), DATA('EV-FED-T0'))

describe('the patch gate', () => {
  it('⭐ admits a data read on a daily chart, and reads it back in the vocabulary\'s words', () => {
    const g = gateTree(PE, {}, 'value', { tf: 'D', symbol: 'AAPL' })
    expect(g.readback).toContain(FORMULA_DATA_READS['EV-FED-T0'].words)
    for (const tf of ['W', 'M']) expect(codeOf(() => gateTree(PE, {}, 'value', { tf }))).toBe(null)
  })
  it('⭐ breadth is served on a daily chart only', () => {
    const adv = DATA('ADVN.NY')
    expect(codeOf(() => gateTree(adv, {}, 'value', { tf: 'D' }))).toBe(null)
    expect(codeOf(() => gateTree(adv, {}, 'value', { tf: 'W' }))).toBe('tree:data-read')
  })
  it('⛔ refuses it below a day, and where the chart is not said', () => {
    for (const ctx of [{ tf: '15' }, { tf: '60' }, {}, null]) {
      expect(codeOf(() => gateTree(PE, {}, 'value', ctx)), JSON.stringify(ctx)).toBe('tree:data-read')
    }
    expect(() => gateTree(PE, {}, 'value', { tf: '15' })).toThrow(/served on a daily, weekly, monthly chart/)
  })
  it('⛔ refuses any field but its value', () => {
    expect(codeOf(() => gateTree(DATA('EV-FRV-Q0', S('high')), {}, 'value', { tf: 'D' }))).toBe('tree:data-read')
  })
  it('⛔ CONTROL: an internal spelling outside the vocabulary keeps the refusal it had', () => {
    expect(codeOf(() => gateTree(DATA('EV-FZZ-Q0'), {}, 'value', { tf: 'D' }))).toBe('tree:symbol-spelling')
  })
})

describe('the vouch', () => {
  const def = (trees, meta = {}) => ({ id: 'u_x', compute: { kind: 'ast', trees }, meta })
  it('⭐ stamps exactly the data reads the trees hold, sorted, and nothing else', () => {
    const d = stampFormulaDataReads(def({ a: PE, b: DATA('ADVN.NY'), c: { type: 'sym', value: 'SPY', args: [S('close')] } }))
    expect(d.meta.formulaDataReads).toEqual(['ADVN.NY', 'EV-FED-T0'])
  })
  it('⭐ a patch that removes the last read takes the record with it (a carried record is never trusted)', () => {
    const d = stampFormulaDataReads(def({ a: S('close') }, { formulaDataReads: ['EV-FED-T0'], other: 1 }))
    expect(d.meta).toEqual({ other: 1 })
  })
})

describe('Unit 2 — UCT\'s own breadth, regime and sentiment series', () => {
  it('⭐ the UCT Breadth Health Score is admitted on a daily chart, in its own words, and refused on a weekly one', () => {
    const score = DATA('UCTHS')
    const g = gateTree(O('>', score, { type: 'num', value: 60 }), {}, 'value', { tf: 'D' })
    expect(g.readback).toContain('UCT Breadth Health Score')
    expect(codeOf(() => gateTree(score, {}, 'value', { tf: 'W' }))).toBe('tree:data-read')
  })
  it('⭐ a six-letter UCT symbol (`UCTA50`) passes the gate, though no plain ticker of that shape would', () => {
    expect(codeOf(() => gateTree(DATA('UCTA50'), {}, 'value', { tf: 'D' }))).toBe(null)
    expect(codeOf(() => gateTree({ type: 'sym', value: 'ABCD50', args: [S('close')] }, {}, 'value', { tf: 'D' }))).toBe('tree:symbol-spelling')
  })
})

describe('Units 3-4 — the Market Indicators library (COT, Cboe volatility, sentiment)', () => {
  it('⭐ a COT series is admitted on daily and weekly charts and read back in its words; a colon in its id is sayable', () => {
    const cot = DATA('COT:ES:COMM')
    for (const tf of ['D', 'W']) expect(codeOf(() => gateTree(cot, {}, 'value', { tf }))).toBe(null)
    expect(gateTree(cot, {}, 'value', { tf: 'D' }).readback).toContain('Commitments of Traders')
    expect(codeOf(() => gateTree(cot, {}, 'value', { tf: '60' }))).toBe('tree:data-read')
  })
})

describe('G5 — a data read states what it assumes about time', () => {
  it('⭐ the applied patch carries one engine note per data read, in its words, with the point-in-time rule', () => {
    const tree = { type: 'sym', value: 'COT:ES:COMM', args: [{ type: 'series', name: 'close' }] }
    const env = { contract: 'uct.authoring.patch/1', baseRevision: 0, assumptions: [],
      ops: [{ op: 'create', name: 'COT', placement: 'pane', outputs: [{ key: 'cot', label: 'COT', tree }] }] }
    const r = applyPatch(null, env, { gateCtx: { tf: 'D', symbol: 'SPY' } })
    expect(r.status, JSON.stringify(r.errors)).toBe('applied')
    const notes = r.assumptions.filter((a) => a.source === 'engine' && /from the day it was public/.test(a.text))
    expect(notes).toHaveLength(1)
    expect(notes[0]).toMatchObject({ output: 'cot' })
    expect(notes[0].text).toContain('Commitments of Traders')
  })
  it('a patch with no data read says nothing about data', () => {
    const tree = { type: 'series', name: 'close' }
    const env = { contract: 'uct.authoring.patch/1', baseRevision: 0, assumptions: [],
      ops: [{ op: 'create', name: 'c', placement: 'pane', outputs: [{ key: 'c', label: 'c', tree }] }] }
    const r = applyPatch(null, env, { gateCtx: { tf: 'D', symbol: 'SPY' } })
    expect(r.assumptions.some((a) => /day it was public/.test(a.text || ''))).toBe(false)
  })
})
