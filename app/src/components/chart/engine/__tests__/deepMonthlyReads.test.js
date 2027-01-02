// (2027-01-02, a blind conversation) A SCRIPT THAT READS FAR BACK IN FINISHED MONTHS DRAWS ON A CHART WITH A LONG HISTORY.
// A script may read 260 finished periods back (`scriptReadBackMax`). The read is a formula column of its own, and past about
// 219 months its reach in bars (months x 21) was over the lookback a member's FORMULA may hold, so the whole indicator was
// refused on any chart with that much history and drew nothing, while the same script drew on a younger symbol.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { computeFor, columnErrors } from '../nativeRegistry'
import { resetScriptColumns, warmScriptLane } from '../scriptColumns'
import { checkBudget, SCRIPT_READ_BUDGET, LOOKBACK_CAP } from '../ast/budget.js'
import { readTree, readDefinition, SCRIPT_READ_BACK_MAX } from '../jsLane/scriptReads.js'
import '../jsLane/install.js'

const bars = (() => {
  const out = []
  for (let at = Date.UTC(1994, 0, 3), i = 0; out.length < 8000; at += 86400000) {
    const day = new Date(at).getUTCDay()
    if (day === 0 || day === 6) continue
    const c = 50 + (i % 97) / 7 + i / 400
    out.push({ t: new Date(at).toISOString().slice(0, 10), o: c - 0.2, h: c + 1, l: c - 1, c, v: 1000 + i })
    i += 1
  }
  return out
})()
/** the close of the k-th finished month before the newest bar's own */
const monthClose = (k) => {
  const ends = []
  bars.forEach((b) => { const m = b.t.slice(0, 7); if (ends.length && ends[ends.length - 1].m === m) ends[ends.length - 1].c = b.c; else ends.push({ m, c: b.c }) })
  return ends[ends.length - 2 - k].c
}
const script = (source, timeframes) => ({ id: 'u_deep', name: 'deep', version: 1,
  compute: { kind: 'script', fn: 'script:u_deep', rev: 1, source, timeframes }, outputs: [{ key: 'r', type: 'line' }] })
const ctx = { tf: 'D', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false, secondary: new Map(), exchangeOf: () => null }

beforeAll(async () => { await warmScriptLane() })
beforeEach(() => resetScriptColumns())

describe('a deep monthly read', () => {
  it('draws, with the value of that month (a page run reads the newest 5,000 bars, 230 months)', () => {
    for (const back of [200, 225]) {
      const cols = computeFor(script(`indicator({ timeframes: ['M'], outputs: { r: {} }, compute(bar) { return { r: bar.isLast ? bar.tf('M', 'close', ${back}) : null } } })`, ['M']), bars, {}, ctx)
      expect(columnErrors(cols), `${back}`).toEqual({})
      expect(cols.r[cols.r.length - 1], `${back}`).toBeCloseTo(monthClose(back), 9)
    }
  })

  it('the deepest read a script may ask for is computed on a longer chart', () => {
    const cols = computeFor(readDefinition({ id: 'u_deep' }, '', 'M', 'close', SCRIPT_READ_BACK_MAX), bars, {}, ctx)
    expect(columnErrors(cols)).toEqual({})
    expect(cols.v[bars.length - 1]).toBeCloseTo(monthClose(SCRIPT_READ_BACK_MAX), 9)
  })

  it('only such a read has the wider reach: a formula of the same shape, or a copy of the budget, keeps the formula limit', () => {
    const tree = readTree('', 'M', 'close', SCRIPT_READ_BACK_MAX)
    expect(checkBudget(tree, SCRIPT_READ_BUDGET).ok).toBe(true)
    expect(checkBudget(tree, undefined).guard).toBe('budget:lookback')
    expect(checkBudget(tree, { ...SCRIPT_READ_BUDGET }).caps.maxLookback).toBe(LOOKBACK_CAP.reach)
    expect(readDefinition({ id: 'x' }, '', 'M', 'close', 230).compute.budget).toBe(SCRIPT_READ_BUDGET)
    expect(readDefinition({ id: 'x' }, '', 'M', 'sma(close,20)').compute.budget).toBe(undefined)
  })
})
