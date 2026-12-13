import { describe, it, expect } from 'vitest'
import { chartSignalBars, marks } from './alertMarks'
import { marks as painterMarks } from './markerPrimitive'

describe('alertMarks — where the chart shows an alert option\'s signal', () => {
  it('the marker painter and the alert rule are ONE predicate', () => {
    expect(painterMarks).toBe(marks)
    expect([1, 0.2, 0, -1, null, NaN].map(marks)).toEqual([true, true, false, false, false, false])
  })

  it('a crossing needs a bar before with a value, on or under the level (ta.crossover)', () => {
    const col = [null, 69.99, 70, 70.01, 69, 71]
    expect(chartSignalBars(col, { kind: 'level', condition: 'cross_above', threshold: 70 })).toEqual([3, 5])
    expect(chartSignalBars(col, { kind: 'level', condition: 'cross_below', threshold: 70 })).toEqual([4])
    expect(chartSignalBars(col, { kind: 'level', condition: 'above', threshold: 70 })).toEqual([3, 5])
  })

  it('a band read on its own bar', () => {
    expect(chartSignalBars([1, 5, 3], { kind: 'level', condition: 'touch_upper', operand: [2, 4, 4] })).toEqual([1])
  })

  it('a mark: drawn or not, never unknown — the first mark after none is "becomes true"', () => {
    const col = [null, 152.3, 151, null, 0, 1]
    expect(chartSignalBars(col, { kind: 'event', policy: 'is_true' })).toEqual([1, 2, 5])
    expect(chartSignalBars(col, { kind: 'event', policy: 'becomes_true' })).toEqual([1, 5])
    expect(chartSignalBars(col, { kind: 'event', policy: 'becomes_false' })).toEqual([3])
  })

  it('a formula yes/no keeps the P0 rule: an unknown bar before makes no edge', () => {
    const col = [NaN, 1, 0, 1, NaN, 1]
    expect(chartSignalBars(col, { kind: 'condition', policy: 'becomes_true' })).toEqual([3])
  })
})
