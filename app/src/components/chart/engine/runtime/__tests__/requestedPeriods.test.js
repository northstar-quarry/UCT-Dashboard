// app/src/components/chart/engine/runtime/__tests__/requestedPeriods.test.js
//
// READ ON TRADINGVIEW: `hist-check-937`, NYSE:RDDT by day, 694 bars: a function that counts the bars since a period opened
// (`if timeframe.change("3M")`), asked of the chart's own weeks and months and of another symbol's days and weeks, and the opening of such a
// period (`time("3M")`). A week belongs to the period its own first day is in.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { toProductBars } from '../../__tests__/vendorHarness/ourSide.js'
import { paste, openDoor, closeDoor } from './memberDoorRun.js'

beforeAll(openDoor)
afterAll(closeDoor)
const cap = JSON.parse(fs.readFileSync(path.join(path.resolve(process.cwd(), '..'), 'tests', 'fixtures', 'vendor', 'harness', 'hist-check-937-rddt-1d-2026-12-27.json'), 'utf8'))
const bars = toProductBars(cap)
const symbol = { ticker: 'RDDT', exchange: 'NYSE', tickerid: 'NYSE:RDDT', securityType: 'Stock' }

describe('a longer period on the bars a request asks for', () => {
  it('opens on the bar TradingView opens it on', () => {
    // (SPY traded on every day of these: its count is TradingView's from the first opening they hold)
    const p = paste(cap.source.text, { bars, symbol, supply: { SPY: bars }, exchangeOf: (t) => (t === 'SPY' ? 'NYSE Arca' : 'NYSE') })
    expect(p.ok, p.reason).toBe(true)
    const at = new Map(cap.plotValues.rows.map((r) => [r[0], r]))
    const off = cap.study.plots.map((plot, i) => {
      const want = cap.bars.rows.map((b) => (at.has(b[0]) ? at.get(b[0])[i + 1] : null))
      const spy = /AMEX:SPY/.test(cap.source.text.split('\n').find((l) => l.startsWith(`${plot.title} = `)))
      const from = spy && plot.title.startsWith('p') ? want.indexOf(0) : 0
      expect(from).toBeGreaterThanOrEqual(0)
      return [plot.title, want.filter((w, j) => j >= from && (w === null ? Number.isFinite(p.plots[i][j]) : w !== p.plots[i][j])).length]
    })
    expect(off).toHaveLength(25)
    expect(off).toEqual(off.map(([title]) => [title, 0]))
  })
  it('⛔ and a coin\'s weeks keep their refusal: another zone\'s Monday', () => {
    const p = paste('//@version=6\nindicator("x")\nf() =>\n    var int n = 0\n    n += 1\n    if timeframe.change("3M")\n        n := 0\n    n\nplot(request.security("COINBASE:BTCUSD", "W", f()))\n', { bars, symbol, exchangeOf: () => 'NYSE' })
    expect(p.ok).toBe(false)
    expect(String((p.declined && p.declined.why) || p.reason)).toMatch(/timeframe\.change/)
  })
})
