// ⭐⭐ (2026-12-11, REPORT-1200 set A cluster 11: legend labels and indicator names, 62 items) A NAME A TRADER CAN READ.
// Graded legends read "UCTA50 Close" (a raw ticker), "Close divided by SPY Close · previous Highest 50 (Close di…" (the
// maths as prose over the assistant's "RS Line vs SPY with 50-Day Channel") and kept "50-Day" after the edit made it
// 20. Two rules, each with its controls (keeping the assistant's name over an unreadable derived one is
// `readableName.js`'s, unchanged):
//   1. a data read is named by the catalogue's words (`tickers` is the wording before, still recognised as automatic);
//   2. a kept name or label follows a number the edit moved (the only number that changed).
import { describe, it, expect } from 'vitest'
import { parseFormula } from '../../engine/ast/parse'
import {
  applyDerivedNaming, dataReadWords, movedNumber, nameOfTree, namingSnapshot, withNumberMoved, NAME_MODES,
} from './derivedName'

const P = (s) => { const r = parseFormula(s); if (!r.ok) throw new Error(`${s}: ${r.error}`); return r.ast }
const row = (key, src, label, extra = {}) => ({ key, label, ast: P(src), style: 'line', ...extra })
const NONE = { renamedDefinition: false, renamedOutputs: new Set() }
const SYM = (value, field = 'close') => ({ type: 'sym', value, args: [{ type: 'series', name: field }] })

describe('1. a data read is named by its words', () => {
  it('⭐ UCTA50 reads as the catalogue name, its close not repeated', () => {
    expect(dataReadWords('UCTA50')).toBe('% of Stocks Above 50-Day MA')
    expect(nameOfTree(SYM('UCTA50'))).toBe('% of Stocks Above 50-Day MA')
  })

  it('CONTROL: another symbol is still its ticker and field', () => {
    expect(dataReadWords('SPY')).toBeNull()
    expect(nameOfTree(SYM('SPY'))).toBe('SPY Close')
  })

  it('CONTROL: the `tickers` and `formula` wordings keep the ticker, so a name saved in them is recognised', () => {
    expect(NAME_MODES).toContain('tickers')
    expect(nameOfTree(SYM('UCTA50'), 0, 'tickers')).toBe('UCTA50 Close')
    expect(nameOfTree(SYM('UCTA50'), 0, 'formula')).toBe('UCTA50 Close')
  })

  it('⭐ a name SAVED in the ticker wording is automatic and moves to the words on the next edit', () => {
    // "Sum 5 (UCTA50 Close)" is the `tickers` wording alone: `legacy` and `formula` upper-case the function ("SUM 5 ...")
    const tree = { type: 'call', name: 'sum', args: [SYM('UCTA50'), { type: 'num', value: 5 }] }
    const model = { name: 'Sum 5 (UCTA50 Close)', scanKey: 'a', rows: [{ key: 'a', label: '', ast: tree, style: 'line' }] }
    const before = namingSnapshot(model)
    expect(before.nameAuto).toBe(true)
    applyDerivedNaming(model, before, NONE)
    expect(model.name).toBe('Sum 5 (% of Stocks Above 50-Day MA)')
  })
})

describe('2. a kept name follows the number the edit moved', () => {
  it('⭐ "50-Day MA" becomes "20-Day MA" when the 50 became 20', () => {
    const model = { name: '50-Day MA', scanKey: 'v', rows: [row('v', 'sma(close, 50)', '')] }
    const before = namingSnapshot(model)
    expect(before.nameAuto).toBe(false)
    model.rows[0].ast = P('sma(close, 20)')
    applyDerivedNaming(model, before, NONE)
    expect(model.name).toBe('20-Day MA')
  })

  it('⭐ a kept label follows its own row\'s number', () => {
    const model = {
      name: 'Two averages', scanKey: 'a',
      rows: [row('a', 'sma(close, 10)', 'Fast 10-day'), row('b', 'sma(close, 50)', 'Slow 50-day')],
    }
    const before = namingSnapshot(model)
    model.rows[1].ast = P('sma(close, 40)')
    applyDerivedNaming(model, before, NONE)
    expect(model.rows[1].label).toBe('Slow 40-day')
    expect(model.rows[0].label).toBe('Fast 10-day')
  })

  it('CONTROL: two numbers moved at once say nothing about which one the name carries', () => {
    expect(movedNumber(JSON.stringify(P('sma(close, 50) > sma(close, 20)')),
      JSON.stringify(P('sma(close, 40) > sma(close, 10)')))).toBeNull()
  })

  it('CONTROL: a name renamed in this very patch is the member\'s and is left as given', () => {
    const model = { name: 'My 50 line', scanKey: 'v', rows: [row('v', 'sma(close, 50)', '')] }
    const before = namingSnapshot(model)
    model.rows[0].ast = P('sma(close, 20)')
    applyDerivedNaming(model, before, { renamedDefinition: true, renamedOutputs: new Set() })
    expect(model.name).toBe('My 50 line')
  })

  it('CONTROL: a number inside another number is never moved', () => {
    expect(withNumberMoved('150-Day and 50-Day', [50, 20])).toBe('150-Day and 20-Day')
    expect(withNumberMoved('2.5x band', [2, 3])).toBe('2.5x band')
  })
})
