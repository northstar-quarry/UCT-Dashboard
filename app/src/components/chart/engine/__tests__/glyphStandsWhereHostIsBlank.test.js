// ⭐⭐ (2026-12-20, set n capability-N041: "a marker set to 'above' in its own pane only draws on bars where another series
// has a value, so a mark meant for every bar shows up only on the histogram bars") AN EVENT GLYPH IN A PANE STANDS ON A
// BAR ITS HOST LEAVES BLANK: on the highest (above) / lowest (below) value the instance's other lines hold there, else on
// a histogram host's base. `binder.glyphStandColumn` -> `markersFor({ standColumn })` -> `paintGlyphMarkers`.
import { describe, it, expect } from 'vitest'
import { glyphStandColumn } from '../binder'
import { markersFor, paintGlyphMarkers, GLYPH_GAP, GLYPH_PX } from '../markerPrimitive'

const recorder = () => {
  const calls = []
  const ctx = new Proxy({}, { get: (_t, k) => (k in _t ? _t[k] : (...a) => { calls.push([k, ...a]) }), set: (t, k, v) => { t[k] = v; return true } })
  return { ctx, calls }
}
const at = (paneIndex) => ({ paneIndex, scaleId: 'right' })
const plot = (key, style, extra = {}) => ({ key, style, ...extra })
const bind = [
  { key: 'k:move', instanceId: 'a', poolKey: 'histogram', plot: plot('move', 'histogram') },
  { key: 'k:heavy', instanceId: 'a', poolKey: 'line', plot: plot('heavy', 'markers', { marker: { position: 'aboveBar', shape: 'diamond' } }) },
]
const MOVE = [NaN, 4.2, NaN, NaN, 5.1]

describe('an event glyph stands on a bar its host leaves blank', () => {
  it('a histogram host: its value where it has one, its base where it has none', () => {
    const cols = new Map([['k:move', MOVE]])
    expect(glyphStandColumn(bind, [at(1), at(1)], 1, cols, 5, 'aboveBar')).toEqual([0, 4.2, 0, 0, 5.1])
  })
  it('another line of the instance: the highest above, the lowest below', () => {
    const withLine = [...bind, { key: 'k:avg', instanceId: 'a', poolKey: 'line', plot: plot('avg', 'line') }]
    const cols = new Map([['k:move', MOVE], ['k:avg', [2, 2, 2, NaN, 2]]])
    const s = [at(1), at(1), at(1)]
    expect(glyphStandColumn(withLine, s, 1, cols, 5, 'aboveBar')).toEqual([2, 4.2, 2, 0, 5.1])
    expect(glyphStandColumn(withLine, s, 1, cols, 5, 'belowBar')).toEqual([2, 2, 2, 0, 2])
  })
  it('CONTROLS: on the price pane (the candle is every bar\'s host) and with no host there is no stand', () => {
    const cols = new Map([['k:move', MOVE]])
    expect(glyphStandColumn(bind, [at(0), at(0)], 1, cols, 5, 'aboveBar')).toBeNull()
    expect(glyphStandColumn(bind, [at(1), at(2)], 1, cols, 5, 'aboveBar')).toBeNull()
  })
  it('the glyph is drawn on a blank host bar, above its stand; without a stand it is not', () => {
    const marks = markersFor({ column: [0, 1, 1, 0, 0], times: [1, 2, 3, 4, 5], marker: { position: 'aboveBar', shape: 'diamond' },
      color: '#ff0', standColumn: [0, 4.2, 0, 0, 5.1] })
    expect(marks.map((m) => m.stand)).toEqual([4.2, 0])
    const blank = { timeToX: (t) => t * 10, priceToY: (p) => 1000 - p * 10, barAt: (t) => (t === 2 ? { value: 4.2 } : { value: undefined }) }
    const { ctx, calls } = recorder()
    paintGlyphMarkers(ctx, marks, blank)
    const tops = calls.filter((c) => c[0] === 'moveTo')
    expect(tops.map((c) => c[1])).toEqual([20, 30])
    expect(tops[1][2]).toBe(1000 - 0 - GLYPH_GAP - GLYPH_PX / 2 - GLYPH_PX / 2)
    const none = recorder()
    paintGlyphMarkers(none.ctx, marks.map(({ stand, ...m }) => m), blank)
    expect(none.calls.filter((c) => c[0] === 'moveTo').map((c) => c[1])).toEqual([20])
  })
})
