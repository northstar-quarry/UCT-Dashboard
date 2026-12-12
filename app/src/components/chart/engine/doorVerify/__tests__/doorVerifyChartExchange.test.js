// ⭐⭐ (2026-12-11, lane G) `doorVerifyEntry.answer` binds the chart's symbol as the chart does: ticker AND exchange
// (`chartExchange`). Synthetic bars and a synthetic script only.
import { describe, expect, it } from 'vitest'
import { answer, columnsOf, pineDefinition, symbolOf } from '../doorVerifyEntry.js'

const BARS = Array.from({ length: 60 }, (_, i) => ({
  t: new Date(Date.UTC(2025, 0, 6) + i * 86400000).toISOString().slice(0, 10),
  o: 100 + i, h: 104 + i, l: 97 + i, c: 101 + i, v: 1000 + i,
}))
const MINTICK = '//@version=5\nindicator("t")\nplot(close + syminfo.mintick * 100)\n'

describe('doorVerifyEntry binds the chart exchange', () => {
  it('symbolOf: ticker and exchange; ticker alone when no exchange is known', () => {
    expect(symbolOf({ sym: 'AAPL', exchange: ' NASDAQ ' })).toEqual({ ticker: 'AAPL', exchange: 'NASDAQ' })
    expect(symbolOf({ sym: 'AAPL', exchange: '' })).toEqual({ ticker: 'AAPL' })
    expect(symbolOf({ sym: 'AAPL' })).toEqual({ ticker: 'AAPL' })
  })
  it('a script reading syminfo.mintick computes with the chart exchange, and answer() passes it through', () => {
    const built = pineDefinition(MINTICK)
    expect(built.definition, JSON.stringify(built).slice(0, 300)).toBeTruthy()
    const withEx = columnsOf(built.definition, BARS, { sym: 'AAPL', tf: 'D', exchange: 'NASDAQ' })
    const bare = columnsOf(built.definition, BARS, { sym: 'AAPL', tf: 'D' })
    expect(withEx.columns, JSON.stringify(withEx).slice(0, 300)).toBeTruthy()
    expect(bare.columns, 'the ticker alone binds no mintick').toBeFalsy()
    const a = answer({ lane: 'pine', source: MINTICK, bars: BARS, sym: 'AAPL', tf: 'D', chartExchange: 'NASDAQ' })
    expect(a.ok, JSON.stringify(a).slice(0, 300)).toBe(true)
    const col = Object.values(a.columns)[0]
    col.forEach((v, i) => expect(v).toBeCloseTo(BARS[i].c + 1, 9))
    const b = answer({ lane: 'pine', source: MINTICK, bars: BARS, sym: 'AAPL', tf: 'D' })
    expect(b.ok).toBe(false)
  })
})
