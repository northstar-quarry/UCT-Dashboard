// ⭐ The rule above the chart as plain-English chips (ruling C, 2026-12-01).
import { describe, it, expect } from 'vitest'
import { ruleChips, ruleLead } from './ruleChips'

const uarDef = { meta: { name: 'Undercut and Rally' }, plots: [{ key: 'uar', style: 'markers', marker: { shape: 'arrowUp' } }],
  compute: { kind: 'ast', ast: { type: 'op', name: '<', args: [{ type: 'series', name: 'low' }, { type: 'offset', value: 1, args: [{ type: 'call', name: 'lowest', args: [{ type: 'series', name: 'low' }, { type: 'num', value: 10 }] }] }] } } }
const uarFlip = { id: 'term:undercut_and_rally', about: "Undercut and rally: UCT's, The lowest low of the last 10 bars",
  choices: [{ label: 'The lowest low of the last 20 bars', message: 'x. 20' }, { label: 'The lowest low of the last 50 bars', message: 'x. 50' }] }

describe('rule chips', () => {
  it('a choice the tool made is a gold-dot flip chip, and its number is not repeated as a setting', () => {
    const { lead, chips } = ruleChips({ def: uarDef, outputs: [{ key: 'uar', label: 'Undercut and Rally', type: 'condition' }],
      settings: [{ id: 's1', caption: 'Lowest 10 (Low)', role: 'length', value: 10, slots: ['a', 'b'] }], flips: [uarFlip], tf: 'D' })
    expect(lead).toBe('Arrow when')
    expect(chips.map((c) => [c.kind, c.text])).toEqual([
      ['plain', 'Undercut and Rally'],
      ['flip', 'the lowest low of the last 10 bars'],
    ])
    expect(chips[1].flip).toBe(uarFlip)
  })
  it('a line that is one number becomes that number\'s chip; other numbers get plain names', () => {
    const def = { meta: { name: 'Lines' }, plots: [{ key: 'a', style: 'line' }, { key: 'b', style: 'line' }] }
    const { chips } = ruleChips({ def, outputs: [{ key: 'a', label: 'EMA 5', type: 'series' }, { key: 'b', label: 'Spread', type: 'series' }],
      settings: [{ id: 's1', caption: 'EMA 5 (Close)', role: 'length', value: 5, slots: ['x'] }, { id: 's2', caption: 'ATR 14', role: 'multiple', value: 1.5, slots: ['y'] }], tf: 'D' })
    expect(chips[0]).toMatchObject({ kind: 'setting', text: '5-day avg', value: 5, name: 'Days in the average' })
    expect(chips[1]).toMatchObject({ kind: 'plain', text: 'Spread' })
    expect(chips[2]).toMatchObject({ kind: 'setting', text: 'Times the average range: 1.5x' })
  })
  it('a condition of several parts reads as several chips', () => {
    const def = { meta: { name: 'Stack' }, plots: [{ key: 'buy', style: 'markers', marker: { shape: 'arrowUp' } }, { key: 'x', style: 'line', label: 'Spread' }] }
    const { chips } = ruleChips({ def, outputs: [{ key: 'buy', label: 'EMA 5 above EMA 13 and EMA 13 above EMA 34', type: 'condition' }, { key: 'x', label: 'Spread', type: 'series' }], tf: 'D' })
    expect(chips.map((c) => c.text)).toEqual(['5-day avg above 13-day avg', '13-day avg above 34-day avg', 'Spread'])
    // one output IS the indicator: it is called what the card calls it, and a name with "and" stays one chip
    expect(ruleChips({ def: { meta: { name: 'Undercut and Rally' }, plots: [{ key: 'u', style: 'markers', marker: { shape: 'arrowUp' } }] },
      outputs: [{ key: 'u', label: 'Undercut', type: 'condition' }] }).chips.map((c) => c.text)).toEqual(['Undercut and Rally'])
  })
  it('the lead follows how it draws', () => {
    expect(ruleLead({ plots: [{ key: 'a', style: 'line' }] })).toBe('Draws')
    expect(ruleLead({ plots: [{ key: 'a', style: 'markers', marker: { shape: 'circle' } }] })).toBe('Mark when')
  })
  it('A3: a door flip whose number no built node holds is dropped and reported, never a chip (mutant: keep unsited flips)', () => {
    const off = { id: 'term:x', about: "Undercut and rally: UCT's, The lowest low of the last 30 bars",
      choices: [{ label: 'The lowest low of the last 20 bars', message: 'x. 20' }] }
    const r = ruleChips({ def: uarDef, outputs: [{ key: 'uar', label: 'Undercut and Rally', type: 'condition' }], flips: [uarFlip, off] })
    expect(r.chips.filter((c) => c.kind === 'flip').map((c) => c.flip.id)).toEqual(['term:undercut_and_rally'])
    expect(r.unsited).toEqual(['term:x'])
  })
})
