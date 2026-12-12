// app/src/components/chart/engine/ast/crossAnyFirstTie.test.js
//
// A chart that does not start at the listing and opens on an exact tie: `ta.cross` on the first bar to leave that tie depends on
// the side held before the chart, so it is withheld there and nowhere else. Python twin: tests/test_cross_any_first_tie.py.
import { describe, it, expect } from 'vitest'
import { historyBeforeChartMask, interpret } from './interpret'

const TREE = { type: 'call', name: 'crossAny', args: [{ type: 'series', name: 'close' }, { type: 'num', value: 10 }] }
const barsOf = (closes) => closes.map((c, i) => ({ t: 1700006400 + i * 86400, o: c, h: c, l: c, c, v: 1 }))
const mask = (closes, listing) => {
  const m = historyBeforeChartMask(TREE, barsOf(closes), undefined, undefined, undefined,
    { varOriginAbsolute: true, barIndexAbsolute: true, historyFromListing: listing, tf: 'D' })
  return m === null ? null : Array.from(m)
}

describe('ta.cross on a chart that opens on a tie', () => {
  it('⚰️ the longer chart crosses on the bar the cut chart called no cross', () => {
    const whole = Array.from(interpret(TREE, barsOf([9, 10, 10, 11, 9])))
    const cut = Array.from(interpret(TREE, barsOf([10, 10, 11, 9])))
    expect([whole[3], cut[2]]).toEqual([1, 0])
  })
  it('that bar is withheld off the listing, and only that one after the first', () => { expect(mask([10, 10, 11, 9, 10, 11], false)).toEqual([1, 0, 1, 0, 0, 0]) })
  it('CONTROL: a chart that opens apart withholds only its first bar', () => { expect(mask([9, 10, 11, 9, 10, 11], false)).toEqual([1, 0, 0, 0, 0, 0]) })
  it('CONTROL: from the listing nothing is withheld', () => { expect((mask([10, 10, 11, 9, 10, 11], true) || []).some(Boolean)).toBe(false) })
})
