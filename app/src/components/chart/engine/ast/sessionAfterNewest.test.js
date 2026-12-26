// app/src/components/chart/engine/ast/sessionAfterNewest.test.js
//
// ⭐⭐ ENGINE 151 — a FINISHED newest daily bar reads the last completed week and month (`hist-check-423`), and its own where the
// exchange's next session stands in another one. The cases are hand-written in `tests/fixtures/ast/session_after_newest.json`; the
// Python twin (`tests/test_pine_session_after_newest.py`) reads the same file.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { interpret, sessionAfterNewest, TF_MERGE, TF_MERGE_NEWEST_CODE } from './interpret'

const FIX = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), '../tests/fixtures/ast/session_after_newest.json'), 'utf8'))
const barsOf = (days, k = 1) => days.map((t, i) => ({ t, o: i + 1, h: i + 1.5, l: i + 0.5, c: (i + 1) * k, v: 100 }))
const merge = (code) => ({ type: TF_MERGE, value: code, args: [{ type: 'series', name: 'close' }] })
const read = (tree, bars, opts) => {
  const sink = new Map()
  const col = Array.from(interpret(tree, bars, {}, undefined, undefined, { historyFromListing: true, chartClockSink: sink, ...opts }))
  const v = col[col.length - 1]
  return { last: Number.isFinite(v) ? v : null, withheld: sink.has(TF_MERGE_NEWEST_CODE), col }
}

describe('the session after a finished newest daily bar', () => {
  for (const c of FIX.cases) {
    it(c.name, () => {
      const bars = barsOf(c.days)
      const opts = { tf: c.tf, newestBarIsForming: c.forming }
      expect(sessionAfterNewest(bars, opts)).toBe(c.next)
      for (const code of ['W', 'M']) {
        const r = read(merge(code), bars, opts)
        expect(r.last, code).toBe(c[code])
        expect(r.withheld, code).toBe(c[code] === null)
      }
    })
  }
  it('a forming bar, an intraday chart and an empty one have no next session', () => {
    const bars = barsOf(FIX.cases[0].days)
    expect(sessionAfterNewest(bars, { tf: 'D', newestBarIsForming: true })).toBeNull()
    expect(sessionAfterNewest(bars, { tf: '60', newestBarIsForming: false })).toBeNull()
    expect(sessionAfterNewest([], { tf: 'D', newestBarIsForming: false })).toBeNull()
    expect(sessionAfterNewest(bars, undefined)).toBeNull()
  })
  it('the newest bar alone changes: every earlier bar is what it is with the state unknown', () => {
    const bars = barsOf(FIX.cases[0].days)
    for (const code of ['W', 'M']) {
      const known = read(merge(code), bars, { tf: 'D', newestBarIsForming: false }).col
      const unknown = read(merge(code), bars, { tf: 'D', newestBarIsForming: null }).col
      expect(known.slice(0, -1)).toEqual(unknown.slice(0, -1))
      expect(Number.isNaN(unknown[bars.length - 1])).toBe(true)
    }
  })
  for (const c of FIX.other) {
    it(c.name, () => {
      const tree = { type: 'sym', value: 'SPY', args: [merge('W')] }
      const r = read(tree, barsOf(FIX.cases[0].days), { tf: 'D', newestBarIsForming: false, symbols: { SPY: barsOf(c.days, 10) } })
      expect(r.last).toBe(c.W)
      expect(r.withheld).toBe(c.W === null)
    })
  }
})
