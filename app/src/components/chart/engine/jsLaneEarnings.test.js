// ⭐⭐ (2026-12-13, path-69-to-99 rank 7) `bar.earnings()` ON AAPL'S REAL EVERY-REPORT READ. state_machine-023 reset an
// earnings state on 'EV-FRL-D0' (the LATEST report only) and painted nothing in 19 years. The fixture is the server's own
// 'EV-FRD-D0' column for AAPL's 15 earnings 8-Ks on the NYSE's sessions (tests/test_js_earnings_helper.py writes and pins
// it): the helper must find every report, on the session after its (after-the-close) date, and count bars from it.
import { beforeAll, describe, expect, it } from 'vitest'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import FIX from './jsLane/__fixtures__/aaplEarningsDaysSince.json'

let Q
beforeAll(async () => { Q = await loadSandbox() })
const bars = FIX.bars
const days = bars.map((b) => b.t)
const data = { 'EV-FRD-D0': FIX['EV-FRD-D0'] }
const run = (source, d = data) => { const r = runScript(Q, source, { bars, inputs: {}, data: d }); if (r.error) throw new Error(JSON.stringify(r.error)); return r }
const col = (r, k) => Array.from(r.columns[k], (v) => (Number.isFinite(v) ? v : null))
const PROGRAM = `indicator({ name: 'e', data: ['EV-FRD-D0'], outputs: { rep: { type: 'value' }, since: { type: 'value' }, gap: { type: 'value' } },
  compute(bar) { const e = bar.earnings(); return { rep: e.reported ? 1 : 0, since: e.barsSince, gap: e.gap } } })`
/** the session after a date: the first bar dated after it */
const sessionAfter = (d) => days.find((t) => t > d)

describe('bar.earnings() on AAPL', () => {
  it('marks every one of the 15 reports, each on the session after its after-the-close date', () => {
    const r = run(PROGRAM)
    const marked = col(r, 'rep').map((v, i) => (v === 1 ? days[i] : null)).filter(Boolean)
    expect(FIX.reports.length).toBe(15)
    expect(marked).toEqual(FIX.reports.map(sessionAfter))
  })

  it('counts bars since the latest report (0 on it, null before the first) and gives that session\'s opening gap', () => {
    const r = run(PROGRAM)
    const since = col(r, 'since'), gap = col(r, 'gap')
    const first = days.indexOf(sessionAfter(FIX.reports[0]))
    expect(since.slice(0, first).every((v) => v === null)).toBe(true)
    expect(since[first]).toBe(0)
    expect(since[first + 5]).toBe(5)
    const want = (bars[first].o / bars[first - 1].c - 1) * 100
    expect(gap[first]).toBeCloseTo(want, 9)
    expect(gap[first + 5]).toBeCloseTo(want, 9)
  })

  it('CONTROL: a reset on the latest-only read (the build that drew nothing) finds at most one report', () => {
    const latest = FIX['EV-FRD-D0'].map((v, i) => (i >= days.indexOf(sessionAfter(FIX.reports.at(-1))) ? v : null))
    const r = run(PROGRAM, { 'EV-FRD-D0': latest })
    expect(col(r, 'rep').filter((v) => v === 1).length).toBe(1)
  })

  it('a program that does not list the read is told which one to list', () => {
    expect(() => runScript(Q, PROGRAM.replace("data: ['EV-FRD-D0'], ", ''), { bars, inputs: {}, data }))
      .toThrow("list it in the indicator's data, data: ['EV-FRD-D0']")
  })
})
