// app/src/components/chart/engine/__tests__/vendorHarness/vendorHarness.lowerTf130.test.js
//
// ⭐ LOWER-TF "1" AND "30" BELOW A DAILY CHART — the two codes `lowerTf.js::LOWER_TF_CODE_WITNESS` left null
// (`lower-tf:unwitnessed`, 27 census10b rows) graded against TradingView's own answers: capture
// vw-lower-tf-1-30-spy-1d-2026-10-02 (AMEX:SPY 1D, RTH), rows M02 (`request.security(.., "30", close)`, the day's last
// regular-session 30m bar), M03 its time, M04 / M05 the same at "1". The supply is TradingView's own intraday bars,
// committed as vw-bar-counters-spy-30 / -1 (2026-10-02). Every bar we PUBLISH must be TradingView's number; a bar
// before the supply is withheld (counted, never compared); and where TradingView itself reads `na` we never publish.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { runOurSide } from './ourSide'

const REPO = path.resolve(process.cwd(), '..')
const H = path.join(REPO, 'tests/fixtures/vendor/harness')
const load = (n) => JSON.parse(fs.readFileSync(path.join(H, n), 'utf8'))
const pine = (lines) => ['//@version=6', 'indicator("ltf130")', ...lines].join('\n')
const on = (cap, lines) => runOurSide({ ...cap, source: { ...cap.source, text: pine(lines) } })
beforeAll(() => { vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1') })
afterAll(() => { vi.unstubAllEnvs() })
vi.stubEnv('VITE_PINE_LOWER_TF_ENABLED', '1')
// ⭐⭐ "closes only" (2026-12-22) — this file grades the RULE on TRADINGVIEW'S OWN bars, so what holds of OUR bars
// (closes only, at 15 / 60 / 240: `lowerTfProven.js`, `lowerTfServing.js`) is set aside here. The product's scope: `lowerTfClosesOnly.test.js`.
vi.mock('../../lowerTfProven.js', async (orig) => ({ ...(await orig()), lowerTfSeriesUnproven: () => null }))
vi.mock('../../lowerTfServing.js', async (orig) => ({ ...(await orig()), lowerTfCodeUnproven: () => null }))
vi.setConfig({ testTimeout: 300000 })

const CAP = load('vw-lower-tf-1-30-spy-1d-2026-10-02.json')
function vendorRow(cap, row) {
  const p = cap.study.plots.find((x) => String(x.title).startsWith(row))
  const k = cap.plotValues.fields.indexOf(p.id)
  const byTime = new Map(cap.plotValues.rows.map((r) => [r[0], r[k]]))
  return cap.bars.rows.map((b) => byTime.get(b[0]))
}
function grade(ours, vendor) {
  const out = { compared: 0, withheld: 0, wrong: [], numberWhereVendorNa: 0 }
  for (let i = 0; i < vendor.length; i++) {
    const o = ours[i]; const v = vendor[i]
    if (!Number.isFinite(o)) { out.withheld += 1; continue }
    if (v === null || v === undefined) { out.numberWhereVendorNa += 1; continue }
    out.compared += 1
    if (Math.abs(o - v) > 1e-9 * Math.max(1, Math.abs(v))) out.wrong.push({ i, ours: o, vendor: v })
  }
  return out
}
const columnOf = (run, title) => {
  const p = run.plots.find((x) => x.title === title)
  return p ? Array.from({ length: CAP.bars.rows.length }, (_, i) => (p.column ? p.column[i] : undefined)) : []
}

describe('lower timeframes "30" and "1" below SPY 1D, graded against TradingView', () => {
  let run
  beforeAll(() => {
    run = on(CAP, [
      'plot(request.security(syminfo.tickerid, "30", close), "M02")',
      'plot(request.security(syminfo.tickerid, "30", time) / 1000.0, "M03")',
      'plot(request.security(syminfo.tickerid, "1", close), "M04")',
      'plot(request.security(syminfo.tickerid, "1", time) / 1000.0, "M05")',
    ])
  }, 300000)
  for (const [row, vendor] of [['M02', 'M02_30'], ['M03', 'M03_30'], ['M04', 'M04_1'], ['M05', 'M05_1']]) {
    it(`${row}: every published bar is TradingView's number, and none where it reads na`, () => {
      expect(run.ok, run.refusal).toBe(true)
      const g = grade(columnOf(run, row), vendorRow(CAP, vendor))
      // eslint-disable-next-line no-console
      console.log('LTF130', row, JSON.stringify({ compared: g.compared, withheld: g.withheld, wrong: g.wrong.length, naV: g.numberWhereVendorNa }))
      expect(g.wrong.slice(0, 3)).toEqual([])
      expect(g.numberWhereVendorNa).toBe(0)
      // every day the supply holds (EVIDENCE c04be9561d: 641 at 30m, 23 at 1m; engine 155 adds a short day to each, 2024-03-13 and
      // 2026-08-31, equal to TradingView's), the rest withheld
      const want = row === 'M02' || row === 'M03' ? 642 : 24
      expect(g.compared).toBe(want)
      expect(g.withheld).toBe(1800 - want)
    })
  }
})
