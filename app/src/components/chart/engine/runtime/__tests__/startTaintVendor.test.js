// ⭐⭐⭐ START-TAINT part 6 AGAINST TRADINGVIEW (2026-12-12): `tools/visual_conformance/probes/vw-start-taint-intraday.pine` on AMEX:SPY 5,
// extended hours. TradingView ran it from ITS first bar; we run it from several bars of the capture's newest 4,200, and every bar we
// draw is the bar it drew. (The whole capture, 20,673 bars from 3 starts, agreed on every one of 452,428 values drawn; this is its tail.)
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { computeRuntimeColumns, runtimeWarmupOf } from '../runtimeColumns.js'

const ROOT = path.resolve(process.cwd(), '..')
const CAP = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/pine/start_taint_spy5.json'), 'utf8'))
const BARS = CAP.bars.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
const at = new Map(CAP.values.map((r) => [r[0], r]))
const theirs = CAP.titles.map((_, k) => BARS.map((b) => { const r = at.get(b.t); return r && r[k + 1] !== null ? r[k + 1] : NaN }))
const NEVER = CAP.titles.indexOf('A00_bar_index_CONTROL')
const run = (from) => computeRuntimeColumns({ id: 'u_v', meta: { runtimeHistory: 'listing' }, plots: CAP.titles.map((label, k) => ({ key: `p${k}`, label })),
  compute: { kind: 'runtime', fn: 'x', rev: 1, source: CAP.source, outputs: Object.fromEntries(CAP.titles.map((_, k) => [`p${k}`, k])) } },
BARS.slice(from), { tf: '5', newestBarIsForming: false, symbol: { ticker: 'SPY', exchange: 'AMEX' }, historyFromListing: false })

describe('a 5-minute chart of SPY draws what TradingView draws', () => {
  it('the probe in the fixture is the probe in the repo', () => {
    expect(CAP.source.replace(/\r\n/g, '\n').trim()).toBe(fs.readFileSync(path.join(ROOT, 'tools/visual_conformance/probes/vw-start-taint-intraday.pine'), 'utf8').replace(/\r\n/g, '\n').trim())
  })
  it.each([0, 777, 1500])('from bar %i of the chart: every bar drawn is the bar TradingView drew', (from) => {
    const cols = run(from)
    CAP.titles.forEach((title, k) => {
      const ours = cols[`p${k}`]
      let drawn = 0
      ours.forEach((v, i) => {
        if (Number.isNaN(v)) return
        drawn += 1
        const w = theirs[k][i + from]
        expect(Math.abs(v - w) <= 1e-6 * Math.max(1, Math.abs(w)), `${title}, bar ${i + from}: ours ${v}, TradingView ${w}`).toBe(true)
      })
      if (k === NEVER) expect(drawn, title).toBe(0)
      else expect(drawn, title).toBeGreaterThan(title.startsWith('T03') ? 500 : 1000)
    })
    expect(runtimeWarmupOf(cols).notice).toMatch(/^Its lines start between [A-Z][a-z]{2} \d+, 2026 and .* Not drawn here: `A00_bar_index_CONTROL`/)
  })
  it('CONTROL: one of TradingView\'s values moved by a cent is seen', () => {
    const cols = run(0)
    const i = 4000
    expect(Math.abs(cols.p0[i] - (theirs[0][i] + 0.01)) <= 1e-6 * Math.abs(theirs[0][i])).toBe(false)
    expect(cols.p0[i]).toBeCloseTo(theirs[0][i], 6)
  })
})
