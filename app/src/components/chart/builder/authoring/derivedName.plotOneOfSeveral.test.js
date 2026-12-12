// ⭐⭐ (2026-12-10, house gallery trend-template-check) PLOT 1 OF SEVERAL LINES WEARS ITS OWN NAME.
// Plot 1's empty label means "follow the definition name" (model.js), right for a one-line indicator. In a definition
// that draws several lines, the first line wore the definition's chip name cut to 12 characters ("Trend Templa")
// beside "SMA 150" and "SMA 200": the legend no longer said which line was the 50-day. With two or more visible lines,
// plot 1 is named like every other line; a single line still follows the definition name.
import { describe, it, expect } from 'vitest'
import { parseFormula } from '../../engine/ast/parse'
import { applyDerivedNaming } from './derivedName'

const P = (s) => { const r = parseFormula(s); if (!r.ok) throw new Error(`${s}: ${r.error}`); return r.ast }
const row = (key, src, label, extra = {}) => ({ key, label, ast: P(src), style: 'line', ...extra })
const NONE = { renamedDefinition: false, renamedOutputs: new Set() }

describe('plot 1 of several lines', () => {
  it('⭐ keeps a name of its own beside the other lines', () => {
    const model = {
      name: 'Trend Template Check', scanKey: 'ma50',
      rows: [row('ma50', 'sma(close, 50)', 'SMA 50'), row('ma150', 'sma(close, 150)', 'SMA 150'),
        row('ma200', 'sma(close, 200)', 'SMA 200')],
    }
    applyDerivedNaming(model, null, NONE)
    expect(model.rows[0].label).not.toBe('')
    expect(model.rows[0].label).toMatch(/SMA 50/)
  })

  it('CONTROL: a one-line indicator\'s plot 1 still follows the definition name', () => {
    const model = { name: 'My average', scanKey: 'value', rows: [row('value', 'sma(close, 50)', 'SMA 50')] }
    applyDerivedNaming(model, null, NONE)
    expect(model.rows[0].label).toBe('')
  })

  it('CONTROL: a hidden second row is not a second line', () => {
    const model = {
      name: 'My average', scanKey: 'value',
      rows: [row('value', 'sma(close, 50)', 'SMA 50'), row('h', 'close > open', 'Up', { hidden: true })],
    }
    applyDerivedNaming(model, null, NONE)
    expect(model.rows[0].label).toBe('')
  })

  it('⭐ alerts-025: a line beside a marker output wears its own name, not the indicator\'s', () => {
    const model = {
      name: 'Two Closes Below 10 SMA', scanKey: 'ma',
      rows: [row('ma', 'sma(close, 10)', '10 SMA'), row('sig', 'close < sma(close, 10)', '2 closes below', { style: 'markers' })],
    }
    applyDerivedNaming(model, null, NONE)
    expect(model.rows[0].label).not.toBe('')
    expect(model.rows[0].label).toMatch(/SMA 10|10 SMA/)
  })
})
