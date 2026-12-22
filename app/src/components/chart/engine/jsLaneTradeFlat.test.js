// ⭐ (2026-12-20, set N N535 x3) bar.trade.enter(side, { flat: 'session' }): an intraday trade closes at the regular session's
// last bar, never carried overnight or filled on an after-hours print, and no entry is taken outside the regular session.
import { beforeAll, describe, expect, it } from 'vitest'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'

let Q
beforeAll(async () => { Q = await loadSandbox() })
// Mon 5 Jan 2026: 15:50, 15:55 regular; 16:00, 16:05 after hours; Tue 6 Jan: 09:25 pre-market, 09:30, 09:35 regular
const ET = (d, hh, mm) => Date.UTC(2026, 0, d, hh + 5, mm) / 1000
const STAMPS = [ET(5, 15, 50), ET(5, 15, 55), ET(5, 16, 0), ET(5, 16, 5), ET(6, 9, 25), ET(6, 9, 30), ET(6, 9, 35)]
const CLOSE = [100, 101, 90, 80, 70, 95, 96]
const bars = STAMPS.map((t, i) => ({ t, o: CLOSE[i], h: CLOSE[i] + 0.2, l: CLOSE[i] - 0.2, c: CLOSE[i], v: 10 }))
const run = (enterOn, opts) => {
  const src = `indicator({ outputs: { n: { type: 'value' } }, compute(bar) {
    if (${JSON.stringify(enterOn)}.includes(bar.index)) bar.trade.enter('long', ${opts})
    const s = bar.trade.stats(); if (bar.isLast) bar.state.t = bar.trade.trades(5)
    return { n: s.trades + s.skipped * 100 } } })`
  const r = runScript(Q, src, { bars, inputs: {}, keepState: true })
  if (r.error) throw new Error(JSON.stringify(r.error))
  return Array.from(r.columns.n)
}
const trades = (enterOn, opts) => {
  const src = `indicator({ outputs: { x: { type: 'value' }, b: { type: 'value' }, r: { type: 'value' } }, compute(bar) {
    if (${JSON.stringify(enterOn)}.includes(bar.index)) bar.trade.enter('long', ${opts})
    const t = bar.trade.trades(1)[0]; return { x: t ? t.exit : null, b: t ? t.exitBar : null, r: t ? (t.reason === 'session' ? 1 : 2) : null } } })`
  const r = runScript(Q, src, { bars, inputs: {} })
  if (r.error) throw new Error(JSON.stringify(r.error))
  const last = (k) => { const v = r.columns[k][r.columns[k].length - 1]; return Number.isFinite(v) ? v : null }
  return { exit: last('x'), exitBar: last('b'), reason: last('r') }
}

describe("bar.trade.enter flat: 'session'", () => {
  it('THE CASE: closes at the regular session\'s last close (15:55), not at an after-hours print or the next open', () => {
    expect(trades([0], "{ flat: 'session' }")).toEqual({ exit: 101, exitBar: 1, reason: 1 })
  })
  it('CONTROL: without it the trade is still open after hours and overnight', () => {
    expect(trades([0], '{}')).toEqual({ exit: null, exitBar: null, reason: null })
  })
  it('takes no entry on a pre-market bar (counted as skipped); the regular open is taken', () => {
    const n = run([4, 5], "{ flat: 'session' }")
    expect(n[4]).toBe(100)                      // one skipped, no trade
    expect(n[6]).toBe(100)                      // the 09:30 entry is open, not yet closed
  })
  it("refuses another value by name", () => {
    expect(() => trades([0], "{ flat: 'day' }")).toThrow(/flat is 'session'/)
  })
})
