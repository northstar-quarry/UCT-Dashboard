import { describe, expect, it } from 'vitest'
import { MAX_CHARTS, keepChart, largestHolding, readChart } from './chartPrefs'

describe('what a Journal chart keeps', () => {
  it('is read back as written, each chart its own', () => {
    let raw = keepChart(null, 'w-1', { opts: { tf: 'W' }, sym: 'SPY' })
    raw = keepChart(raw, 'w-2', { opts: { tf: '15' }, sym: null })
    expect(readChart(raw, 'w-1')).toEqual({ opts: { tf: 'W' }, sym: 'SPY' })
    expect(readChart(raw, 'w-2')).toEqual({ opts: { tf: '15' }, sym: null })
    expect(readChart(raw, 'w-3')).toEqual({ opts: {}, sym: null })
  })
  it('never throws on something it did not write, and never reads what is not its own', () => {
    for (const bad of ['{', 'null', '[]', 7, { 'w-1': 'x' }, { 'w-1': { opts: [] } }]) expect(readChart(bad, 'w-1')).toEqual({ opts: {}, sym: null })
    expect(readChart({}, 'constructor')).toEqual({ opts: {}, sym: null })
  })
  it('keeps the newest when there are too many', () => {
    let raw = null
    for (let i = 0; i <= MAX_CHARTS; i += 1) raw = keepChart(raw, `w-${i}`, { opts: { n: i } })
    expect(Object.keys(JSON.parse(raw))).toHaveLength(MAX_CHARTS)
    expect(readChart(raw, 'w-0').opts).toEqual({})
    expect(readChart(raw, `w-${MAX_CHARTS}`).opts).toEqual({ n: MAX_CHARTS })
  })
  it('opens on the largest holding, long or short, never an option', () => {
    expect(largestHolding([{ symbol: 'A', shares: 10, entryPrice: 10 }, { symbol: 'B', shares: -5, entryPrice: 100 }, { symbol: 'C', isOption: true, shares: 99, entryPrice: 99 }])).toBe('B')
    for (const none of [null, [], [{ symbol: 'A' }]]) expect(largestHolding(none)).toBeNull()
  })
})
