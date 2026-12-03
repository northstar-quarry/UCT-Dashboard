// ⛔⛔ (2026-11-30) A SCRIPT'S TIME, ONE ANSWER ON BOTH HOSTS. `bar.time` is ms since 1970, UTC (the contract); the chart's
// bars carry a date bar as its ISO date and an intraday bar as unix SECONDS, which the sandbox handed over verbatim (every
// intraday `bar.time` 1000x small, `bar.session` in January 1970). The shared fixture (`tests/fixtures/js_time_parity.json`,
// columns derived by Python's zoneinfo, `tests/_js_time_oracle.py`) is reproduced exactly here on the chart's bars and by
// the server lane on the bar store's (`tests/test_script_lane_time_parity.py`).
import { describe, it, expect, beforeAll } from 'vitest'
import fs from 'fs'
import path from 'path'
import { loadSandbox, runScript, barTimeMs } from './jsLane/jsSandbox.js'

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
})
