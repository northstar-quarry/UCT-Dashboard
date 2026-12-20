// ⭐ (2026-12-20, N117 looks note N423: "a percent histogram shows 'NaN%' on every scale tick") LWC's own `type: 'percent'`
// builds its formatter with the PRECISION where it takes the price SCALE (10^precision): precision 0 divides by zero and
// precision 2 rounds to halves. A percent output's scale and crosshair are formatted here, at its own decimals.
import { describe, it, expect } from 'vitest'
import { seriesOptionsForPlot, percentText } from './pool'

const fmtOf = (plot) => seriesOptionsForPlot({ key: 'p', style: 'histogram', ...plot }, {}).priceFormat

describe('a percent output\'s price scale', () => {
  it('⭐ reads whole percents at decimals 0 (the case that showed NaN%)', () => {
    const f = fmtOf({ valueFormat: 'percent', precision: 0, legend: { decimals: 0, percent: true } })
    expect(f.type).toBe('custom')
    expect([12.3, 0, -7.6, 100].map(f.formatter)).toEqual(['12%', '0%', '-8%', '100%'])
    expect(f.minMove).toBe(1)
  })

  it('⭐ keeps two decimals exactly, not rounded to halves', () => {
    const f = fmtOf({ valueFormat: 'percent', precision: 2 })
    expect(f.formatter(12.34)).toBe('12.34%')
    expect(f.formatter(1.01)).toBe('1.01%')
  })

  it('never prints minus zero, and an empty value prints nothing', () => {
    expect(percentText(-0.2, 0)).toBe('0%')
    expect(percentText(-0.001, 2)).toBe('0.00%')
    expect(percentText(NaN, 2)).toBe('')
    expect(percentText(null, 2)).toBe('')
  })

  it('is one frozen format per precision, so a re-bind is not an option change', () => {
    expect(fmtOf({ valueFormat: 'percent', precision: 1 })).toBe(fmtOf({ valueFormat: 'percent', precision: 1 }))
    expect(Object.isFrozen(fmtOf({ valueFormat: 'percent', precision: 1 }))).toBe(true)
  })

  it('⛔ CONTROL: a price and a volume keep LWC\'s own formats', () => {
    expect(fmtOf({ precision: 2 }).type).toBe('price')
    expect(fmtOf({ valueFormat: 'volume', precision: 0 }).type).toBe('volume')
  })
})
