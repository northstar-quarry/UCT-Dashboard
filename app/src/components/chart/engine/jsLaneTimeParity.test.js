// ⛔⛔ (2026-11-30) A SCRIPT'S TIME, ONE ANSWER ON BOTH HOSTS. `bar.time` is ms since 1970, UTC (the contract); the chart's
// bars carry a date bar as its ISO date and an intraday bar as unix SECONDS, which the sandbox handed over verbatim (every
// intraday `bar.time` 1000x small, `bar.session` in January 1970). The shared fixture (`tests/fixtures/js_time_parity.json`,
// columns derived by Python's zoneinfo, `tests/_js_time_oracle.py`) is reproduced exactly here on the chart's bars and by
// the server lane on the bar store's (`tests/test_script_lane_time_parity.py`).
import { describe, it, expect, beforeAll } from 'vitest'
import fs from 'fs'
import path from 'path'
import { loadSandbox, runScript, barTimeMs } from './jsLane/jsSandbox.js'
import { answerJob } from './jsLane/jsWorkerCore.js'
import { packBars } from './jsLane/packBars.js'

const ROOT = path.resolve(globalThis.process.cwd(), '..')
const FX = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/js_time_parity.json'), 'utf8'))
let Q
beforeAll(async () => { Q = await loadSandbox() })
const vals = (c) => Array.from(c, (v) => (Number.isFinite(v) ? v : null))

describe('a script reads the same time on the chart and on the server', () => {
  it('barTimeMs: an ISO date is UTC midnight, unix seconds and ms are one instant', () => {
    expect(barTimeMs('2026-02-26')).toBe(Date.UTC(2026, 1, 26))
    expect(barTimeMs(1772116200)).toBe(1772116200000)
    expect(barTimeMs(1772116200000)).toBe(1772116200000)
    expect(barTimeMs(NaN)).toBe(null)
  })
  for (const name of Object.keys(FX.cases)) {
    it(`⭐ ${name}: every column is the fixture's, on the chart's own bars`, () => {
      const c = FX.cases[name]
      const r = runScript(Q, FX.source, { bars: c.chart_bars })
      for (const [k, col] of Object.entries(c.columns)) expect(vals(r.columns[k]), `${name}.${k}`).toEqual(col)
    })
  }
  // ⛔⛔ (2026-12-22) the chart runs a script in the worker, over packed rows; the worker read their time a second time
  it('⭐⭐ the chart\'s worker gives the dates the page gives, 1962 to today, on date bars and intraday bars', () => {
    const src = 'indicator({ outputs: { t: {}, y: {} }, compute(bar) { return { t: bar.time, y: new Date(bar.time).getUTCFullYear() } } })'
    const days = ['1962-01-02', '1969-12-31', '1970-01-01', '1970-06-01', '1971-06-07', '1973-03-02', '1973-03-05', '1999-12-31', '2026-12-21']
    const row = (t) => ({ t, o: 1, h: 1, l: 1, c: 1, v: 1 })
    const chart = days.map(row)
    const worker = (bars) => answerJob(Q, { id: 1, source: src, bars: packBars(bars) }).columns
    expect(vals(worker(chart).t)).toEqual(days.map((d) => Date.parse(d)))
    expect(vals(worker(chart).y)).toEqual(days.map((d) => Number(d.slice(0, 4))))
    expect(vals(worker(chart).t)).toEqual(vals(runScript(Q, src, { bars: chart }).columns.t))
    expect(vals(worker([row(1772116200), row(1772116500)]).t)).toEqual([1772116200000, 1772116500000])
  })
  it('⭐⭐ the lowest low of the last 3 years is not one of 1971', () => {
    const src = `indicator({ outputs: { lo: {} }, compute(bar) {
      const s = bar.state; s.t = s.t || []; s.l = s.l || []; s.t.push(bar.time); s.l.push(bar.low)
      const from = bar.time - 3 * 365.25 * 864e5
      return { lo: Math.min(...s.l.filter((_, i) => s.t[i] >= from)) } } })`
    const bars = [['1971-06-07', 1], ['2001-01-02', 20], ['2024-06-03', 90], ['2026-12-21', 100]].map(([t, l]) => ({ t, o: l, h: l, l, c: l, v: 1 }))
    expect(vals(answerJob(Q, { id: 1, source: src, bars: packBars(bars) }).columns.lo)[3]).toBe(90)
  })
})
