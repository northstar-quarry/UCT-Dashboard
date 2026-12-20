// ⭐ (2026-12-20, set M M026 x5, multi_part-D007) A series with no value on the newest bar writes no value tag: the library
// tags the last VALUED point, so an up-volume histogram on a down day kept yesterday's number on the axis.
import { describe, it, expect } from 'vitest'
import { createBinder, newestBarEmpty } from '../binder'
import { createFakeChart } from './fakeChart'

const N = 30
const bars = Array.from({ length: N }, (_, i) => ({ t: 1700000000 + i * 86400, o: 50, h: 51, l: 49, c: 50, v: 1 }))
const UP = Float64Array.from({ length: N }, (_, i) => (i % 2 === 0 ? 100 + i : NaN))     // the newest bar (29) is a down day
const DOWN = Float64Array.from({ length: N }, (_, i) => (i % 2 === 1 ? 200 + i : NaN))
const def = {
  id: 'updown', schemaVersion: 1, version: 1, label: 'Up/down volume', inputs: [],
  plots: [
    { key: 'up', label: 'Up volume', style: 'histogram', color: '#26a69a', legend: { decimals: 0 } },
    { key: 'down', label: 'Down volume', style: 'histogram', color: '#ef5350', legend: { decimals: 0 } },
  ],
}
function bind(cols) {
  const fake = createFakeChart()
  const binder = createBinder({ chart: fake.chart, LWC: fake.LWC })
  binder.sync({
    enabled: true,
    instances: [{ instanceId: 'inst:updown:1', defId: 'updown', inputs: {} }],
    registry: { getDefinition: () => def, computeFor: () => cols, hasAnyFinite: () => true, columnKeys: (d) => d.plots.map((p) => p.key) },
    bars, adjustTime: (t) => t, plan: { fresh: true },
    applyData: (series, data) => series.setData(data),
    resolvePlacement: () => ({ paneIndex: 1, scaleId: 'right', scaleOptions: null, lastValue: true }),
  })
  // the options each series was created with, by its title or colour
  const made = fake.calls.filter((c) => c.method === 'addSeries').map((c) => c.args[c.args.length - 2] || c.args[1] || {})
  return made.filter((o) => o && (o.color === '#26a69a' || o.color === '#ef5350'))
}

describe('a series empty on the newest bar shows no value tag', () => {
  it('THE CASE: on a down day the up-volume series has no tag; the down-volume one keeps its tag', () => {
    const made = bind({ up: UP, down: DOWN })
    const up = made.find((o) => o.color === '#26a69a'), down = made.find((o) => o.color === '#ef5350')
    expect(down.lastValueVisible).toBe(true)
    expect(up.lastValueVisible).toBe(false)
  })
  it('newestBarEmpty: a value, a blank, a displaced plot, a column not one row per bar', () => {
    expect(newestBarEmpty({ plot: {} }, UP, N)).toBe(true)
    expect(newestBarEmpty({ plot: {} }, DOWN, N)).toBe(false)
    expect(newestBarEmpty({ plot: { displace: 26 } }, UP, N)).toBe(false)
    expect(newestBarEmpty({ plot: { displace: -5 } }, UP, N)).toBe(false)
    expect(newestBarEmpty({ plot: { displaceInput: { key: 'off' } } }, UP, N)).toBe(false)
    expect(newestBarEmpty({ plot: {} }, UP, N + 5)).toBe(false)
    expect(newestBarEmpty({ plot: {} }, null, N)).toBe(false)
  })
})
