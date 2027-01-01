// ⭐ "Fired N times in the last year", computed on the member's own chart (ruling A, 2026-12-01).
import { describe, it, expect } from 'vitest'
import { countFires, windowStart, signalKeys, firedWords, lastWords } from './fireCount'

const days = (n, from = '2025-01-01') => {
  const out = []
  const d = new Date(`${from}T00:00:00Z`)
  for (let i = 0; i < n; i += 1) { out.push({ time: d.toISOString().slice(0, 10), close: 100 + i }); d.setUTCDate(d.getUTCDate() + 1) }
  return out
}
const def = { plots: [{ key: 'line', style: 'line' }, { key: 'buy', style: 'markers', marker: { shape: 'arrowUp' } }] }

describe('fire count', () => {
  it('counts the bars a signal marks in the last year of THIS chart', () => {
    const bars = days(500)
    // a yes every 10th bar across all 500; the last year is the last 366 bars (inclusive of the newest)
    const compute = () => ({ outputs: [{ key: 'line', values: bars.map((b) => b.close) }, { key: 'buy', values: bars.map((_, i) => (i % 10 === 0 ? 1 : 0)) }] })
    const f = countFires(compute, def, bars)
    const start = windowStart(bars)
    const expected = bars.map((_, i) => i).filter((i) => i >= start && i % 10 === 0).length
    expect(f.count).toBe(expected)
    expect(f.key).toBe('buy')
    expect(firedWords(f)).toBe(`Happened ${expected} times in the last year`)
  })
  it('the newest one is found on the whole chart, and dated with its year when it is over a year back', () => {
    const bars = days(500)
    const at = (k) => countFires(() => ({ outputs: [{ key: 'buy', values: bars.map((_, i) => (i === k ? 1 : 0)) }] }), def, bars)
    expect(at(490)).toMatchObject({ count: 1, lastBar: bars[490].time })
    expect(lastWords(at(490))).toBe('Last on May 6')
    expect(at(40)).toMatchObject({ count: 0, lastBar: bars[40].time })
    expect(lastWords(at(40))).toBe('Last on Feb 10, 2025')
    expect(at(-1).lastBar).toBeNull()
  })
  it('a NaN (an events column) is not a yes', () => {
    const bars = days(30)
    const compute = () => ({ outputs: [{ key: 'buy', values: bars.map((_, i) => (i === 3 ? 1 : NaN)) }] })
    expect(countFires(compute, def, bars).count).toBe(1)
  })
  it('a count that cannot be computed is null, never zero', () => {
    const bars = days(30)
    expect(countFires(() => { throw new Error('no') }, def, bars)).toBeNull()
    expect(countFires(() => ({ outputs: null }), def, bars)).toBeNull()
    expect(countFires(null, def, bars)).toBeNull()
    expect(countFires(() => ({ outputs: [] }), { plots: [{ key: 'line', style: 'line' }] }, bars)).toBeNull()   // a line has no count
  })
  it('signal keys: markers and condition outputs, never a hidden helper', () => {
    expect(signalKeys({ plots: [{ key: 'a', style: 'markers' }, { key: 'h', hidden: true }] }, [{ key: 'h', type: 'condition' }, { key: 'c', type: 'condition' }]))
      .toEqual(['a', 'c'])
  })
  it('zero fires is said as such', () => {
    expect(firedWords({ count: 0, days: 365 })).toBe('Did not happen in the last year on this chart')
    expect(firedWords({ count: 1, days: 365 })).toBe('Happened once in the last year')
  })
})
