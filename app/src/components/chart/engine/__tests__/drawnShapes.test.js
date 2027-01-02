// ⭐⭐ (2027-01-01, a blind run of forty) A bulb, a flower's petals and dots sized by volume were typed as the character '●': a few
// pixels across at every size asked. `bar.shape` is a figure of exactly so many pixels, and a label's or a cell's text is as many
// pixels as its number says.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import fs from 'fs'
import path from 'path'
import { loadSandbox, runScript } from '../jsLane/jsSandbox.js'
import { definitionFromScript } from '../../builder/authoring/jsScriptAnswer.js'
import { computeFor } from '../nativeRegistry'
import { resetScriptColumns, warmScriptLane } from '../scriptColumns'
import { runtimeObjectsOf } from '../runtime/runtimeObjects.js'
import { toRenderState } from '../objectRenderState'
import { paintObjects, labelGeometry, textSizePx, LABEL_GEOMETRY } from '../objectCanvas'
import '../jsLane/install.js'

const ROOT = path.resolve(globalThis.process.cwd(), '..')
const BARS = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/js_drawings_parity.json'), 'utf8')).bars
let Q
beforeAll(async () => { Q = await loadSandbox(); await warmScriptLane() })
beforeEach(() => resetScriptColumns())

const SRC = (calls) => `indicator({ pane: 'price', outputs: { c: { type: 'value' } }, compute(bar) {
  if (bar.index === bar.count - 1) { ${calls} }
  return { c: bar.close } } })`
const stateOf = (calls) => {
  const source = SRC(calls)
  const def = definitionFromScript({ source }, runScript(Q, source, { bars: BARS }).meta, { id: 'u_shape001' })
  return toRenderState(runtimeObjectsOf(computeFor(def, BARS, {}, { newestBarIsForming: false })).live, { bars: BARS })
}
/** Every canvas call, with the colours set before it. */
const painted = (rs) => {
  const out = []; const set = {}
  const ctx = new Proxy({}, { get: (_, k) => (k === 'measureText' ? () => ({ width: 40 }) : (...a) => { out.push([k, a, { ...set }]) }),
    set: (_, k, v) => { set[k] = v; return true } })
  const tally = paintObjects(ctx, rs, { timeToX: () => 300, priceToY: (p) => 500 - p, width: 1e13, height: 600 })
  return { calls: out, tally, of: (k) => out.filter((c) => c[0] === k) }
}

describe('bar.shape draws a figure of so many pixels', () => {
  it('⭐ a circle of 40 is 40 pixels across, on its point, in its colour', () => {
    const p = painted(stateOf("bar.shape('a', bar.index, 100, 'circle', { size: 40, color: '#f5c542' })"))
    expect(p.of('translate').map((c) => c[1])).toEqual([[300, 400]])
    expect(p.of('ellipse')[0][1].slice(0, 4)).toEqual([0, 0, 20, 20])
    expect(p.of('fill')[0][2].fillStyle.toLowerCase()).toBe('#f5c542')
    expect(p.tally.drawn.label).toBe(1)
  })

  it('⭐ an oval, turned and nudged: a petal', () => {
    const p = painted(stateOf("bar.shape('a', bar.index, 100, 'circle', { size: 10, height: 24, angle: 72, offsetX: 9, offsetY: -3, color: '#f9a8d4' })"))
    expect(p.of('translate')[0][1]).toEqual([309, 397])
    expect(p.of('rotate')[0][1][0]).toBeCloseTo((72 * Math.PI) / 180, 9)
    expect(p.of('ellipse')[0][1].slice(2, 4)).toEqual([5, 12])
  })

  it('every kind stays inside its own size', () => {
    for (const kind of ['square', 'diamond', 'triangleUp', 'triangleDown', 'star']) {
      const p = painted(stateOf(`bar.shape('a', bar.index, 100, '${kind}', { size: 30, height: 20, color: '#ffffff' })`))
      const pts = [...p.of('moveTo'), ...p.of('lineTo')].map((c) => c[1])
      expect(pts.length, kind).toBeGreaterThan(2)
      for (const [x, y] of pts) { expect(Math.abs(x), kind).toBeLessThanOrEqual(15.001); expect(Math.abs(y), kind).toBeLessThanOrEqual(10.001) }
    }
  })

  it('a border alone is an outline; no colour at all is still seen', () => {
    const ring = painted(stateOf("bar.shape('a', bar.index, 100, 'circle', { size: 20, border: '#22d3ee', borderWidth: 2 })"))
    expect(ring.of('fill')).toEqual([])
    expect(ring.of('stroke')[0][2]).toMatchObject({ strokeStyle: '#22D3EE', lineWidth: 2 })
    expect(painted(stateOf("bar.shape('a', bar.index, 100, 'heart')")).of('fill')[0][2].fillStyle).toBe('#2962FF')
  })

  it('one id is one shape, and bar.remove takes it away', () => {
    expect(stateOf("bar.shape('a', bar.index, 100, 'star'); bar.shape('a', bar.index, 120, 'star')").labels.length).toBe(1)
    expect((stateOf("bar.shape('a', bar.index, 100, 'star'); bar.shape('b', bar.index, 100, 'star'); bar.remove('a')").labels || []).length).toBe(1)
  })

  it('⛔ a size or a kind it does not hold is refused by name', () => {
    expect(() => runScript(Q, SRC("bar.shape('a', bar.index, 1, 'circle', { size: 900 })"), { bars: BARS })).toThrow(/size is a number of pixels from 2 to 300/)
    expect(() => runScript(Q, SRC("bar.shape('a', bar.index, 1, 'blob')"), { bars: BARS })).toThrow(/kind is one of circle, square/)
  })
})

describe('text is as many pixels as its number', () => {
  it('⭐ a label at 40 is written at 40, not at 12', () => {
    const p = painted(stateOf("bar.label('a', bar.index, 100, 'Hi', { style: 'center', color: '#00000000', size: 40 })"))
    expect(p.of('fillText')[0][2].font).toMatch(/\b40px /)
  })

  it('a number that is a word\'s keeps the word\'s measured lengths; one between grows with it', () => {
    expect(labelGeometry(12)).toBe(LABEL_GEOMETRY.normal)
    expect(labelGeometry('large')).toBe(LABEL_GEOMETRY.large)
    const [a, b, c] = [labelGeometry(12), labelGeometry(15), labelGeometry(18)]
    expect(b.px).toBe(15)
    expect(b.bodyH).toBeGreaterThan(a.bodyH)
    expect(b.bodyH).toBeLessThan(c.bodyH)
  })

  it('a table cell at 16 is 16, and a word is its word', () => {
    expect(textSizePx(16, 'boxTable')).toBe(16)
    expect(textSizePx(14, 'boxTable')).toBe(textSizePx('normal', 'boxTable'))
  })
})
