// app/src/components/chart/engine/runtime/__tests__/burstsOfDrawings.test.js
//
// ─── MANY DRAWINGS MADE ON ONE BAR: WHICH ONES TRADINGVIEW CLEARS ───────────────────────────────────────────────────
//
// `hist-check-654` to `-656` (NYSE:RDDT 1D, read 2026-12-25): how many are left, and the oldest of them, after every create of a burst, on
// past bars and on the chart's last one (`objectPool.js::toCollect`).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { toCollect } from '../../objectPool.js'
import { buildObjectLane, runObjectLane } from '../objectLane.js'
import { closeDoor, openDoor, paste } from './memberDoorRun.js'

vi.setConfig({ testTimeout: 120000 })
beforeEach(openDoor)
afterEach(closeDoor)

const DIR = resolve(__dirname, '../../../../../../../tests/fixtures/vendor/harness')
const load = (n) => JSON.parse(readFileSync(resolve(DIR, `hist-check-${n}-rddt-1d-2026-12-25.json`), 'utf8'))

describe.each([654, 655, 656])('hist-check-%i', (n) => {
  it('every count on every bar, and the drawings left', () => {
    const cap = load(n)
    const bars = cap.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
    const r = paste(cap.source.text, { bars, symbol: { ticker: 'RDDT', exchange: 'NYSE', tickerid: 'NYSE:RDDT' } })
    expect(r.ok, r.reason).toBe(true)
    expect(r.errors).toEqual({})
    const at = new Map(cap.plotValues.rows.map((row) => [row[0], row]))
    r.plots.forEach((col, k) => {
      const wrong = bars.map((b, i) => [i, col[i], at.get(b.t)[k + 1]]).filter(([, g, w]) => (w === null ? !Number.isNaN(g) : g !== w))
      expect(wrong.slice(0, 5), cap.study.plots[k].title).toEqual([])
    })
    const ys = (list, key) => list.map((o) => Math.round(o[key] * 1e6) / 1e6).sort((a, b) => a - b)
    const ours = r.objects.live.filter((o) => o.family === 'line').map((o) => o.props)
    expect(ys(ours, 'y1')).toEqual(ys(cap.objects.records.lines, 'y1'))
  })
})

describe('the page lane clears by the same rule', () => {
  const N = 30
  const BARS = Array.from({ length: N }, (_, i) => ({ t: 86400 * (20000 + i), o: 1, h: 2, l: 0, c: 1, v: 1 }))
  const run = (body) => {
    const lane = buildObjectLane(`//@version=6\nindicator("t", overlay = true, max_lines_count = 5)\n${body}\n`, { tf: 'D', newestBarIsForming: false, bars: BARS })
    expect(lane.ok).toBe(true)
    const series = ['o', 'h', 'l', 'c', 'v'].map((f) => Float64Array.from(BARS.map((b) => b[f])))
    return runObjectLane(lane, { bars: N, series, confirmed: true, readTime: (i) => BARS[i].t }).live.filter((o) => o.family === 'line').map((o) => [o.createdBar, o.props.y1])
  }
  const burst = (k) => Array.from({ length: k }, (_, j) => `    line.new(bar_index, ${j}.0, bar_index + 1, ${j}.0)`).join('\n')
  it('on a past bar the oldest go, the bar\'s own among them', () => {
    // 14 made: 11 -> 5 left, then three more
    expect(run(`if bar_index == 10\n${burst(14)}`)).toEqual([6, 7, 8, 9, 10, 11, 12, 13].map((y) => [10, y]))
  })
  it('on the last bar those of earlier bars go first, and a collection that takes one stops there', () => {
    // three old ones: at 8 new there are 11, and the three go: 8 left; at 11 new, 6 of the bar's own: 5, then two more
    expect(run(`if bar_index < 3\n    line.new(bar_index, 90.0, bar_index + 1, 90.0)\nif barstate.islast\n${burst(8)}`)).toHaveLength(8)
    expect(run(`if bar_index < 3\n    line.new(bar_index, 90.0, bar_index + 1, 90.0)\nif barstate.islast\n${burst(13)}`)).toEqual([6, 7, 8, 9, 10, 11, 12].map((y) => [N - 1, y]))
  })
})

it('one a variable holds is never taken, and is counted', () => {
  const all = [1, 2, 3, 4].map((id) => ({ id, createdBar: id < 3 ? 5 : 9 }))
  const ids = (bar, last, held) => toCollect(all, 4, 1, bar, last, (id) => held === id).map((o) => o.id)
  expect([ids(9, 20, 1), ids(9, 9, 1), ids(9, 9, 0), ids(10, 10, 0)]).toEqual([[2, 3, 4], [2], [1, 2], [1, 2, 3]])
})
