// ⭐⭐ (2026-12-11, dev set A, fix lane U) AN ENGINE SEARCH BOUND IS NOT A SETTING.
// session_seasonal-023's only setting was "Value when length 300": valuewhen's window is a bound this engine needs, never
// a number the member asked for. barssince's window ("within the last 20 bars") stays a setting.
import { describe, it, expect } from 'vitest'
import { parseFormula } from '../../engine/ast/parse'
import { settingsOfTrees } from './derivedSettings'

const P = (s) => { const r = parseFormula(s); if (!r.ok) throw new Error(`${s}: ${r.error}`); return r.ast }
const values = (src) => settingsOfTrees([{ key: 'v', tree: P(src) }]).map((s) => s.value)

describe('valuewhen window', () => {
  it('⭐ is not a setting; the numbers of its condition still are', () => {
    const v = values('valuewhen(crossover(close, sma(close, 50)), close, 500)')
    expect(v).not.toContain(500)
    expect(v).toContain(50)
  })
  it('CONTROL: barssince window is a setting', () => {
    expect(values('barssince(close > sma(close, 50), 20)')).toContain(20)
  })
  it('CONTROL: the same number elsewhere in the formula is still a setting', () => {
    expect(values('valuewhen(close > highest(close, 500), close, 500)')).toContain(500)
  })
})
