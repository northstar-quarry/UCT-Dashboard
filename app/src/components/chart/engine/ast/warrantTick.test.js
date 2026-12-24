// @vitest-environment node
//
// ⭐ ENGINE 152 — `syminfo.mintick` / `syminfo.pricescale` OF A NASDAQ WARRANT: 0.0001 and 10000, as TradingView's own symbol record and both
// plots say on every bar (`vw-mintick-dfliw` / `-grrrw`); a unit and a share stay at 0.01 (`-yhnau`, `-aapl`).
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { symbolConstants } from './bind.js'

const cap = (f) => JSON.parse(fs.readFileSync(path.resolve(process.cwd(), '..', 'tests/fixtures/vendor/harness', `${f}-1d-2026-10-02.json`), 'utf8'))
const at = (ticker, exchange = 'NASDAQ') => { const c = symbolConstants({ ticker, exchange }); return [c['syminfo.mintick'], c['syminfo.pricescale']] }

describe('the tick of a Nasdaq listing', () => {
  it.each(['dfliw', 'grrrw', 'yhnau'])('%s: what TradingView says', (f) => {
    const { symbol, plotValues: { fields, rows } } = cap(`vw-mintick-${f}`)
    const [tick, scale] = at(symbol.name)
    expect(Number(scale)).toBe(symbol.pricescale)
    expect(Number(tick)).toBeCloseTo(symbol.minmov / symbol.pricescale, 12)
    const k = fields.indexOf('plot_1')
    expect(rows.every((r) => Math.abs(r[k] - Number(tick)) < 1e-12)).toBe(true)
  })
  it('only a fifth letter W after four, and only on Nasdaq', () => {
    expect(at('AAPL')).toEqual(['0.01', '100'])
    expect(at('SNOW')).toEqual(['0.01', '100'])
    expect(at('ABCDW', 'NYSE')).toEqual(['0.01', '100'])
  })
})
