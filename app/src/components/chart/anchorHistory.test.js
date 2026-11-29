// "No bars at the date" waits for the whole history (review of #2947, M2; LOW 1: the store D/W/M branch had no rail).
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { anchorHistoryDone, anchorEarliestNote } from './anchorHistory'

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
  it('StockChart decides its note with this function, passing the store\'s deepPending', () => {
    const src = readFileSync(resolve(globalThis.process.cwd(), 'src/components/StockChart.jsx'), 'utf8')
    expect(src).toMatch(/const _anchorHistoryDone = anchorHistoryDone\(\{/)
    expect(src).toMatch(/deepPending: \(\) => storeDeepPending\(sym, resolvedTf\)/)
  })
})

// (owner rule 2026-11-29) the note's label: an intraday earliest cannot be proven the listing start (the lake's index has no
// backfill-from-floor marker, tools/history_lake/FORMAT.md section 6); D/W/M's deep join holds the listing.
describe('anchorEarliestNote', () => {
  it('D/W/M: "showing the earliest"', () => {
    expect(anchorEarliestNote({ tf: 'D', date: '1/3/2006', first: '1/4/2010', intraday: false })).toBe('No D bars at 1/3/2006: showing the earliest, 1/4/2010')
  })
  it('intraday: "oldest bars loaded: <date>", never "showing the earliest"', () => {
    const s = anchorEarliestNote({ tf: '15m', date: '1/3/2006', first: '3/4/2019', intraday: true })
    expect(s).toBe('No 15m bars at 1/3/2006; oldest bars loaded: 3/4/2019')
    expect(s).not.toMatch(/showing the earliest/)
  })
  it('StockChart labels its note with this function, passing isIntraday', () => {
    const src = readFileSync(resolve(globalThis.process.cwd(), 'src/components/StockChart.jsx'), 'utf8')
    expect(src).toMatch(/anchorEarliestNote\(\{[^}]*intraday: !!isIntraday/)
    expect(src).not.toMatch(/showing the earliest, \$\{/)
  })
})
