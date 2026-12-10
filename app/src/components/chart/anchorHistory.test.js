// "No bars at the date" waits for the whole history (review of #2947, M2; LOW 1: the store D/W/M branch had no rail).
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { anchorHistoryDone, anchorInGap, anchorGapProved } from './anchorHistory'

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
  it('anchorGapProved: only with settled rows, and days held on both sides of the date', () => {
    const at = (iso) => Date.parse(`${iso}T00:00:00Z`)
    const days = (...isos) => isos.map((t) => ({ t }))
    const DAYS = days('2016-05-10', '2016-05-11', '2025-02-13', '2025-02-14')
    const HOURS = [{ t: at('2016-05-11') / 1000 + 19 * 3600 }]
    const say = (o) => anchorGapProved({ dateMs: at('2018-10-14'), barMs: at('2016-05-11') + 19 * 3600e3, tf: '60',
      toMs: (v) => (typeof v === 'number' ? v * 1000 : at(v)), settledRows: (tf) => (tf === 'D' ? DAYS : HOURS), ...o })
    expect(say({}), 'SNDK 1h').toBe(true)
    expect(say({ settledRows: (tf) => (tf === 'D' ? DAYS : null) }), 'its window filling, failed or a saved copy').toBe(false)
    expect(say({ settledRows: (tf) => (tf === 'D' ? null : HOURS) }), 'its days not settled, or not held').toBe(false)
    expect(say({ settledRows: (tf) => (tf === 'D' ? days('2016-05-11', '2018-10-12', '2025-02-13') : HOURS) }), 'it traded then: intraday rows we lack').toBe(false)
    expect(say({ settledRows: (tf) => (tf === 'D' ? days('2016-05-10', '2016-05-11', '2016-06-01', '2025-02-13') : HOURS) }), 'it traded after the bar shown').toBe(false)
    expect(say({ settledRows: (tf) => (tf === 'D' ? days('2016-05-11') : HOURS) }), 'no later day held').toBe(false)
    const d = { tf: 'D', barMs: at('2016-05-11') }
    expect(say({ ...d, settledRows: () => DAYS }), 'D').toBe(true)
    expect(say({ tf: '240', settledRows: (tf) => (tf === 'D' ? null : DAYS) }), 'a custom intraday one').toBe(false)
    expect(say({ ...d, settledRows: () => null })).toBe(false)
    expect(say({ ...d, settledRows: () => days('2016-05-11') }), 'D, nothing later held').toBe(false)
    expect(say({ ...d, settledRows: () => null, ownRows: DAYS }), 'a host that brought its own bars').toBe(true)
    expect(say({ settledRows: null, ownRows: HOURS }), '...intraday ones prove nothing').toBe(false)
    expect(say({ ...d, dateMs: at('2016-05-14'), settledRows: () => DAYS }), 'a weekend').toBe(false)
  })
  it('StockChart decides its note with this function, passing the store\'s deepPending', () => {
    const src = readFileSync(resolve(globalThis.process.cwd(), 'src/components/StockChart.jsx'), 'utf8')
    expect(src).toMatch(/const _anchorHistoryDone = anchorHistoryDone\(\{/)
    expect(src).toMatch(/deepPending: \(\) => storeDeepPending\(sym, resolvedTf\)/)
  })
})
