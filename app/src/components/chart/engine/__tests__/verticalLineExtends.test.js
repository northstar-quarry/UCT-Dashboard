// (2026-12-12, lane V; impossible_refuse-026) ⚰️ `line.new(x, low, x, high, extend = extend.both)`, the usual way to mark a date from
// top to bottom, was drawn as a near-flat diagonal across the whole chart.
import { describe, it, expect } from 'vitest'
import { paintObjects } from '../objectCanvas.js'

const draw = (line, m = {}) => {
  const at = []; const ctx = new Proxy({}, { get: (_, k) => (...a) => { if (k === 'moveTo' || k === 'lineTo') at.push(a) }, set: () => true })
  paintObjects(ctx, { lines: [{ id: 1, color: '#fff', width: 1, ...line }], boxes: [], labels: [], fills: [] }, { timeToX: (t) => t, priceToY: (p) => p, width: 400, height: 300, ...m }); return at
}
const UP = { x1: 100, x2: 100, y1: 200, y2: 120 }; const DOWN = { x1: 100, x2: 100, y1: 120, y2: 200 }

describe('a vertical line', () => {
  it('extended both ways runs from top to bottom where it stands, on the plot or past the newest bar', () => {
    expect(draw({ ...UP, extend: 'both' })).toEqual([[100, 300], [100, 0]]); expect(draw({ ...DOWN, extend: 'both' })).toEqual([[100, 0], [100, 300]])
    expect(draw({ ...UP, x1: 900, x2: 900, extend: 'both' })).toEqual([[900, 300], [900, 0]])
  })
  it('extended one way goes on past that end only', () => {
    expect(draw({ ...UP, extend: 'right' })).toEqual([[100, 200], [100, 0]]); expect(draw({ ...UP, extend: 'left' })).toEqual([[100, 300], [100, 120]])
    expect(draw({ ...DOWN, extend: 'right' })).toEqual([[100, 120], [100, 300]]); expect(draw({ ...UP, extend: 'none' })).toEqual([[100, 200], [100, 120]])
  })
  it('a POINT (both ends one place) extended runs flat to the side, never up or down (2026-12-20, set N N076)', () => {
    expect(draw({ x1: 100, x2: 100, y1: 150, y2: 150, extend: 'right' })).toEqual([[100, 150], [400, 150]])
    expect(draw({ x1: 100, x2: 100, y1: 150, y2: 150, extend: 'both' })).toEqual([[0, 150], [400, 150]])
  })
  it('CONTROL: a sloped or flat one still runs to the sides, on its slope', () => {
    expect(draw({ x1: 100, x2: 200, y1: 100, y2: 150, extend: 'both' })).toEqual([[0, 50], [400, 250]]); expect(draw({ x1: 100, x2: 200, y1: 100, y2: 100, extend: 'both' })).toEqual([[0, 100], [400, 100]])
  })
})
