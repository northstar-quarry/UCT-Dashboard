// ⛔ (2026-11-29, #3227) THE CHART'S CURRENTNESS VERDICT READS THE HELD-HISTORY SIGNAL. A SOURCE rail: StockChart's verdict is
// computed inline in a 23k-line render and its badge reads 'stale' in jsdom whatever the bars say (no live feed), so a
// render rail cannot tell UPDATING from LIVE there. The hook binding `_historyStaging` must be taken from useChartBars and
// handed to intradayBarCurrentness. The behaviour is railed where it lives: utils/marketSession.historyStaging.test.js
// (the verdict) and chart/useBarSnapshotBars.historyStaging.test.jsx (the hook, over a real store).
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// (vitest runs from app/)
const src = readFileSync(resolve(process.cwd(), 'src/components/StockChart.jsx'), 'utf8')

describe('StockChart wires the held-history signal into its currentness verdict', () => {
  it('takes _historyStaging from the bars hook and passes it to intradayBarCurrentness', () => {
    const hook = src.indexOf('} = useChartBars(')
    expect(hook, 'the bars hook is destructured').toBeGreaterThan(0)
    const destructure = src.slice(src.lastIndexOf('const {', hook), hook)
    expect(destructure, 'the binding is taken from useChartBars').toMatch(/(^|[\s,{])_historyStaging[\s,]/)
    const at = src.indexOf('intradayBarCurrentness({')
    expect(at, 'the verdict is computed').toBeGreaterThan(0)
    const call = src.slice(at, src.indexOf('})', at))
    expect(call, 'the held signal reaches the verdict').toMatch(/historyStaging:\s*!!_historyStaging/)
  })
})
