// "No bars at the date" waits for the whole history (review of #2947, M2; LOW 1: the store D/W/M branch had no rail).
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { anchorHistoryDone, anchorInGap } from './anchorHistory'

const base = { anchorEarliest: true, hasOverride: false, overridePending: false, intraday: false, validating: false, fetchDepth: 12500, fullTarget: 12500, store: true, deepPending: () => false }

describe('anchorHistoryDone', () => {
  it('not before the held rows: done', () => { expect(anchorHistoryDone({ ...base, anchorEarliest: false, validating: true })).toBe(true) })
  it('a host\'s bars: done once no longer pending', () => {
    expect(anchorHistoryDone({ ...base, hasOverride: true, overridePending: true })).toBe(false)
    expect(anchorHistoryDone({ ...base, hasOverride: true, overridePending: false, deepPending: () => true })).toBe(true)
  })
  it('intraday: done once its window answered', () => {
    expect(anchorHistoryDone({ ...base, intraday: true, validating: true })).toBe(false)
    expect(anchorHistoryDone({ ...base, intraday: true, fetchDepth: 1, deepPending: () => true })).toBe(true)
  })
  it('store D/W/M: the full depth asked, settled, AND no deep history still due', () => {
    expect(anchorHistoryDone({ ...base, fetchDepth: 2000 }), 'the full depth not asked yet').toBe(false)
    expect(anchorHistoryDone({ ...base, validating: true }), 'still reading').toBe(false)
    expect(anchorHistoryDone({ ...base, deepPending: () => true }), 'the deep history is still due').toBe(false)
    expect(anchorHistoryDone(base)).toBe(true)
    expect(anchorHistoryDone({ ...base, deepPending: () => { throw new Error('x') } }), 'a throw reads as not due').toBe(true)
  })
  it('legacy D/W/M (no store): the full depth asked and settled', () => {
    expect(anchorHistoryDone({ ...base, store: false, deepPending: () => true })).toBe(true)
    expect(anchorHistoryDone({ ...base, store: false, fetchDepth: 2000 })).toBe(false)
  })
  it('anchorInGap: further back than any market closure leaves the newest bar', () => {
    const at = (iso) => Date.parse(`${iso}T00:00:00Z`)
    const gap = (date, bar, tf) => anchorInGap(at(date), at(bar), tf)
    // the longest closures: September 2001 (the 10th to the 17th), a holiday weekend
    for (const tf of ['1', '5', '60', '240', 'D']) expect([gap('2001-09-16', '2001-09-10', tf), gap('2018-10-14', '2016-05-11', tf)], tf).toEqual([false, true])
    expect([gap('2018-10-14', '2018-10-12', 'W'), gap('2018-10-18', '2018-10-19', 'W'), gap('2018-10-14', '2018-09-14', 'W')]).toEqual([false, false, true])
    expect([gap('2018-10-31', '2018-10-01', 'M'), gap('2018-12-31', '2018-10-01', '3M'), gap('2018-10-31', '2018-07-01', 'M')]).toEqual([false, false, true])
    expect([anchorInGap(NaN, 1, 'D'), anchorInGap(1, NaN, 'D')]).toEqual([false, false])
  })
  it('StockChart decides its note with this function, passing the store\'s deepPending', () => {
    const src = readFileSync(resolve(globalThis.process.cwd(), 'src/components/StockChart.jsx'), 'utf8')
    expect(src).toMatch(/const _anchorHistoryDone = anchorHistoryDone\(\{/)
    expect(src).toMatch(/deepPending: \(\) => storeDeepPending\(sym, resolvedTf\)/)
  })
})
