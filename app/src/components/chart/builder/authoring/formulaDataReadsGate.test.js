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

describe('Units 5-7 (2026-11-29) — more UCT data; a CURRENT level\'s past values are refused by name', () => {
  const N = (value) => ({ type: 'num', value })
  const call = (name, ...args) => ({ type: 'call', name, args })
  const WALL = DATA('EV-FGC-D0')
  it('⭐ the RS Rating, UCT 20, the Exposure Rating, estimates, insiders and news are in the vocabulary, each its history named', () => {
    for (const t of ['EV-FRR-D0', 'EV-FUM-D0', 'EV-FXP-D0', 'EV-FEN-D0', 'EV-FER-D0', 'EV-FIN-D0', 'EV-FNC-D0']) {
      expect(FORMULA_DATA_READS[t], t).toBeTruthy()
      expect(FORMULA_DATA_READS[t].current, t).toBeUndefined()
      expect(codeOf(() => gateTree(O('>', DATA(t), N(0)), {}, 'value', { tf: 'D' })), t).toBe(null)
    }
    expect(FORMULA_DATA_READS['EV-FRR-D0'].words).toMatch(/never backfilled/)
    expect(FORMULA_DATA_READS['EV-FXP-D0'].words).toMatch(/history begins 2026-08-22/)
    // a snapshot series may be looked back over: its past values are what UCT recorded on those nights
    expect(codeOf(() => gateTree(call('sma', DATA('EV-FRR-D0'), N(10)), {}, 'value', { tf: 'D' }))).toBe(null)
  })
  it('⭐ a current level is readable against this bar (arithmetic, comparison, a pointwise function)', () => {
    expect(FORMULA_DATA_READS['EV-FGC-D0'].current).toBe(true)
    expect(codeOf(() => gateTree(O('>', S('close'), WALL), {}, 'value', { tf: 'D' }))).toBe(null)
    expect(codeOf(() => gateTree(call('abs', O('-', S('close'), WALL)), {}, 'value', { tf: 'D' }))).toBe(null)
  })
  it('⛔ an offset, a look-back function or another timeframe over a current level is refused by name', () => {
    const cases = [
      [{ type: 'offset', value: 1, args: [WALL] }, /1 bar back/],
      [call('sma', WALL, N(5)), /`sma` reads it over earlier bars/],
      [call('crossOver', S('close'), DATA('EV-FDK-D0')), /`crossOver` reads it/],
      [O('-', S('close'), call('highest', DATA('EV-FMX-D0'), N(20))), /`highest`/],
      [{ type: 'tf', value: 'W', args: [WALL] }, /another timeframe/],
    ]
    for (const [tree, why] of cases) {
      expect(codeOf(() => gateTree(tree, {}, 'value', { tf: 'D' })), JSON.stringify(tree)).toBe('tree:data-read-current')
      expect(() => gateTree(tree, {}, 'value', { tf: 'D' })).toThrow(why)
      expect(() => gateTree(tree, {}, 'value', { tf: 'D' })).toThrow(/current level only, so its past values cannot be read/)
    }
  })
  it('⛔ CONTROL: the same offset over price is no refusal (the rule names the current read, not offsets)', () => {
    expect(codeOf(() => gateTree(O('>', S('close'), { type: 'offset', value: 1, args: [S('close')] }), {}, 'value', { tf: 'D' }))).toBe(null)
  })
  it('⛔ what UCT does not supply is no read at all (model book, congress, a level\'s history)', () => {
    for (const t of ['EV-FMB-D0', 'EV-FCT-D0', 'EV-FLH-D0', 'EV-FES-D0']) expect(FORMULA_DATA_READS[t], t).toBeUndefined()
  })
})

describe('Part I2 (2026-11-30) — the macro series UCT already pulls, each on the session it became public', () => {
  const N = (value) => ({ type: 'num', value })
  const MACRO = ['EV-FTY-D0', 'EV-FTW-D0', 'EV-FTS-D0', 'EV-FFR-D0', 'EV-FCY-D0', 'EV-FUR-D0', 'EV-FIC-D0']
  it('⭐ yields, the 2s10s spread, fed funds, CPI, unemployment and claims are in the vocabulary, each its history named', () => {
    for (const t of MACRO) {
      expect(FORMULA_DATA_READS[t], t).toBeTruthy()
      expect(FORMULA_DATA_READS[t].current, t).toBeUndefined()
      expect(FORMULA_DATA_READS[t].words, t).toMatch(/history begins/)
      expect(codeOf(() => gateTree(O('>', DATA(t), N(0)), {}, 'value', { tf: 'D' })), t).toBe(null)
    }
    expect(FORMULA_DATA_READS['EV-FTY-D0'].words).toMatch(/known from the session after it/)
    expect(FORMULA_DATA_READS['EV-FUR-D0'].words).toMatch(/backfilled from the latest revised history never are/)
    // a dated series may be looked back over: each past value is what was published by then
    const sma = { type: 'call', name: 'sma', args: [DATA('EV-FTS-D0'), N(20)] }
    expect(codeOf(() => gateTree(sma, {}, 'value', { tf: 'D' }))).toBe(null)
  })
  it('⭐ (2026-11-30) FRED is read by series id on the bars path, never as a financial field', () => {
    // the owner ruling of 2026-11-30: the high-yield spread is `FRED:BAMLH0A0HYM2`, not a refused `request.financial` id
    for (const t of ['EV-FFD-D0', 'EV-FHY-D0']) expect(FORMULA_DATA_READS[t], t).toBeUndefined()
    const hy = FORMULA_DATA_READS['FRED:BAMLH0A0HYM2']
    expect(hy && hy.venue).toBe('bars')
    expect(hy.words).toMatch(/high-yield credit spread/)
    expect(hy.words).toMatch(/never a later revision on an earlier date/)
    expect(codeOf(() => gateTree(O('>', DATA('FRED:BAMLH0A0HYM2'), N(5)), {}, 'value', { tf: 'D' }))).toBe(null)
    expect(codeOf(() => gateTree(DATA('FRED:BAMLH0A0HYM2'), {}, 'value', { tf: '15' }))).toBe('tree:data-read')
    expect(codeOf(() => gateTree(DATA('FRED:BAMLH0A0HYM2', S('high')), {}, 'value', { tf: 'D' }))).toBe('tree:data-read')
    expect(FORMULA_DATA_READS['FRED:NFCI'].charts).toEqual(['D', 'W'])
  })
})

describe('E108 (2026-11-30) — open interest, analyst ratings, 13F ownership and news sentiment, each point in time', () => {
  const N = (value) => ({ type: 'num', value })
  const MORE = ['EV-FOC-D0', 'EV-FOP-D0', 'EV-FOR-D0', 'EV-FUG-D0', 'EV-FDW-D0', 'EV-FAR-D0', 'EV-FPT-D0',
    'EV-FHO-D0', 'EV-FHS-D0', 'EV-FHC-D0', 'EV-FNT-D0', 'EV-FLS-D0']
  it('⭐ each is in the vocabulary as a dated read (never a current-only level), admitted on a daily chart', () => {
    for (const t of MORE) {
      expect(FORMULA_DATA_READS[t], t).toBeTruthy()
      expect(FORMULA_DATA_READS[t].current, t).toBeUndefined()
      expect(codeOf(() => gateTree(O('>', DATA(t), N(0)), {}, 'value', { tf: 'D' })), t).toBe(null)
    }
    expect(FORMULA_DATA_READS['EV-FUG-D0'].words).toMatch(/known from the session after its own date/)
    expect(FORMULA_DATA_READS['EV-FHO-D0'].words).toMatch(/never the quarter's end/)
    expect(FORMULA_DATA_READS['EV-FOC-D0'].words).toMatch(/history begins with the log's first session/)
    // a dated series may be looked back over: each past value is what UCT held by then
    const sma = { type: 'call', name: 'sma', args: [DATA('EV-FOR-D0'), N(20)] }
    expect(codeOf(() => gateTree(sma, {}, 'value', { tf: 'D' }))).toBe(null)
  })
})
