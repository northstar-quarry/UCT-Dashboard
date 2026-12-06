// Coverage item 5 (2026-12-06): a polyline TradingView draws is graded, never ignored.
//
// Until `tools/vendor_harness/tv_capture.js` read `graphics().dwgpolylines()`, no capture held a polyline. A script
// whose whole drawing is one polyline (the GAPS `polyline` probe) then counted ZERO vendor objects, and our door,
// which draws no polyline, graded "neither side draws an object": a MATCH for a drawing the member never sees.
// The witnesses (tests/fixtures/vendor/polyline/spy-1d-2026-12-06.json) were taken with the fixed snippet.
//
// MUTANT (proved red when written): dropping `polylines` from the vendor total and the polyline gap in
// `compare.mjs::gradeObjects` grades the probe MATCH again.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { compareObjects, polylineGap } from '../../../../../../../tools/vendor_harness/compare.mjs'

const W = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../../../../../tests/fixtures/vendor/polyline/spy-1d-2026-12-06.json'), 'utf8'))
const vendor = (id) => ({ counts: W.scripts[id].counts, unreadable: [] })
const NO_PROGRAM = { drawsObjects: false, ok: true }

describe('coverage item 5 — polylines in a capture', () => {
  it('the witnesses hold TradingView\'s polylines (the capture side reads them now)', () => {
    expect(W.scripts['vw-polyline-gaps-probe'].polylines[0].points.map((p) => p.y)).toEqual([725.665, 736.2])
    expect(W.scripts['vw-polyline-gaps-probe'].xIndex).toEqual([289, 299]) // bar_index - 10 and bar_index
    expect(W.scripts['vw-zigzag-polyline'].polylines[0].points).toHaveLength(40) // 40 pivots; bar 10 is both a high and a low
    expect(W.scripts['multicator-table'].counts.polylines).toBe(7)
    expect(W.scripts['bull-vs-bear-market-intraday-sessions-kioseff-trading'].counts.polylines).toBe(2)
  })

  it.each(['vw-polyline-gaps-probe', 'vw-zigzag-polyline'])('⛔ %s: a polyline-only drawing is a DIVERGE that names it, never MATCH', (id) => {
    const g = compareObjects(vendor(id), NO_PROGRAM)
    expect(g.verdict).toBe('DIVERGE')
    expect(g.reason).toMatch(/1 polyline\(s\)/)
  })

  it('CONTROL: with no polyline in the capture the same empty side still MATCHes', () => {
    const counts = { ...W.scripts['vw-polyline-gaps-probe'].counts, polylines: 0 }
    expect(compareObjects({ counts, unreadable: [] }, NO_PROGRAM).verdict).toBe('MATCH')
    expect(polylineGap({ counts })).toBe(null)
  })

  it('multicator-table: its seven HUD polylines are named in the gap', () => {
    expect(polylineGap(vendor('multicator-table'))).toBe('TradingView draws 7 polyline(s) and this chart draws no polyline')
  })
})
