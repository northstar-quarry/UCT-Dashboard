// (2026-12-30: a health score of 18.5 read 19 beside its name and in its table, and 18 on the price scale)
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { WHOLE_NUMBER_FORMAT, wholeText } from './wholeNumberFormat.js'
import { seriesOptionsForPlot } from './pool'
import { priceFormatForDecimals } from '../chartViewOptions'

const plot = (more) => seriesOptionsForPlot({ key: 'p', style: 'line', ...more }, {}).priceFormat

describe('a scale that shows whole numbers', () => {
  it('writes the nearest one, as the name row does', () => {
    expect([18.5, 18.9, 18.4, 136.67, 0, -7.6].map(wholeText)).toEqual(['19', '19', '18', '137', '0', '\u22128'])
    for (const v of [18.5, 18.9, 0.49, 99.5]) expect(wholeText(v)).toBe(v.toFixed(0))
  })
  it('never writes minus zero, and nothing for no number', () => {
    expect([-0.4, NaN, null, undefined, Infinity].map(wholeText)).toEqual(['0', '', '', '', ''])
  })
  it('is what an output of no decimals and a price axis set to none both get, one frozen object', () => {
    expect(plot({ precision: 0 })).toBe(WHOLE_NUMBER_FORMAT)
    expect(priceFormatForDecimals(0)).toBe(WHOLE_NUMBER_FORMAT)
    expect(Object.isFrozen(WHOLE_NUMBER_FORMAT)).toBe(true)
    expect(WHOLE_NUMBER_FORMAT).toMatchObject({ type: 'custom', precision: 0, minMove: 1 })
  })
  it('CONTROL: one decimal, a volume and a percent keep the formats they had', () => {
    expect(plot({ precision: 1 })).toEqual({ type: 'price', precision: 1, minMove: 0.1 })
    expect(plot({ precision: 0, valueFormat: 'volume' }).type).toBe('volume')
    expect(plot({ precision: 0, valueFormat: 'percent' }).formatter(12.6)).toBe('13%')
    expect(priceFormatForDecimals(2)).toEqual({ type: 'price', precision: 2, minMove: 0.01 })
  })
  it('CONTROL: the library itself still takes the floor at precision 0, which is why this exists', () => {
    const src = readFileSync(createRequire(import.meta.url).resolve('lightweight-charts/package.json').replace('package.json', 'dist/lightweight-charts.development.mjs'), 'utf8')
    const at = src.indexOf('_private__formatAsDecimal(price) {')
    expect(at).toBeGreaterThan(0)
    expect(src.slice(at, at + 400)).toContain('let intPart = Math.floor(price)')
  })
})
