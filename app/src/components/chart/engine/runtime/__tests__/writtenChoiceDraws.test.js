// app/src/components/chart/engine/runtime/__tests__/writtenChoiceDraws.test.js
//
// READ ON TRADINGVIEW: `hist-check-936`, NYSE:RDDT by day, 694 bars, through the member's own door.
//   a1-a3   a timeframe a helper of the script switches on: the week's
//   b1-b3   the same switched off, `enabled ? tf : na`: a request with no timeframe reads the chart's own
//   c1, c2  no text, and a plain `na`: the chart's own too
//   d1, d2  a function whose last line writes a drawing in one arm of a choice, the choice a setting's or the call's own
//   d3, d4  `#37af00.t(20)`, the script's method called on a colour written out, beside Pine's own `color.t` and `color.r`
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { toProductBars } from '../../__tests__/vendorHarness/ourSide.js'
import { paste, openDoor, closeDoor } from './memberDoorRun.js'

beforeAll(openDoor)
afterAll(closeDoor)
const cap = JSON.parse(fs.readFileSync(path.join(path.resolve(process.cwd(), '..'), 'tests', 'fixtures', 'vendor', 'harness', 'hist-check-936-rddt-1d-2026-12-27.json'), 'utf8'))

describe('a write that draws in one arm of a choice, and what stands beside it', () => {
  it('every column is TradingView\'s on every bar, and every line stands where TradingView draws it', () => {
    const bars = toProductBars(cap)
    const p = paste(cap.source.text, { bars, symbol: { ticker: 'RDDT', exchange: 'NYSE', tickerid: 'NYSE:RDDT', securityType: 'Stock' }, exchangeOf: () => 'NYSE' })
    expect(p.ok, p.reason).toBe(true)
    const at = new Map(cap.plotValues.rows.map((r) => [r[0], r]))
    const off = cap.study.plots.map((plot, i) => [plot.title, cap.bars.rows.filter((b, j) => {
      const want = at.has(b[0]) ? at.get(b[0])[i + 1] : null
      const got = p.plots[i][j]
      return want === null ? Number.isFinite(got) : !(Math.abs(want - got) <= 1e-9 * Math.max(1, Math.abs(want)))
    }).length])
    expect(off).toEqual(off.map(([title]) => [title, 0]))
    const drawn = p.objects.live.map((o) => [o.family, o.props.y1, o.props.y2])
    expect(drawn).toHaveLength(18)
    expect(drawn).toEqual(cap.objects.records.lines.map((l) => ['line', l.y1, l.y2]))
  })
})
