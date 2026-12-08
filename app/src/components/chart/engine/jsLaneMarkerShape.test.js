// ⭐⭐ (2026-12-04, capability matrix B0060) A JAVASCRIPT INDICATOR'S MARKER TAKES ITS OWN SHAPE. The formula lane draws a
// circle, a square or an arrow; a JavaScript marker was always the arrow at the bar, so "put a blue dot when ..." as a
// JavaScript indicator drew an arrow. `shape` is one of the twelve the chart draws (3c, 2026-12-08: the glyph primitive
// draws the eight LWC cannot, and the lane's contract lists all twelve); any other spelling keeps the arrow.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import fs from 'fs'
import path from 'path'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import { plotsFromScriptMeta, MARKER_SHAPES } from './jsLane/scriptDrawings.js'
import { definitionFromScript } from '../builder/authoring/jsScriptAnswer.js'
import { MARKER_SHAPES as SCHEMA_SHAPES, validateDefinition } from './defSchema'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import './jsLane/install.js'

const ROOT = path.resolve(globalThis.process.cwd(), '..')
const BARS = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/js_drawings_parity.json'), 'utf8')).bars
const CONTRACT = fs.readFileSync(path.join(ROOT, 'api/data/script_lane_contract.md'), 'utf8')
let Q
beforeAll(async () => { Q = await loadSandbox(); await warmScriptLane() })
beforeEach(() => resetScriptColumns())

const src = (shape) => `indicator({ pane: 'price', outputs: { dot: { type: 'marker', position: 'below', color: '#2962ff'${
  shape === undefined ? '' : `, shape: ${JSON.stringify(shape)}`} } }, compute(bar) { return { dot: bar.close > bar.open } } })`
const markerOf = (shape) => {
  const r = runScript(Q, src(shape), { bars: BARS })
  const def = definitionFromScript({ source: src(shape) }, r.meta, { id: 'u_jsshape0001' })
  return { meta: r.meta.outputs.dot, plot: def.plots.find((p) => p.key === 'dot'), def }
}

describe('a JavaScript marker draws the shape it declares', () => {
  it('THE CASE: a circle is a circle, through the sandbox, the plot and the stored definition', () => {
    const { meta, plot, def } = markerOf('circle')
    expect(meta.shape).toBe('circle')
    expect(plot.marker.shape).toBe('circle')
    expect(plot.marker.position).toBe('belowBar')
    expect(validateDefinition(def).errors || []).toEqual([])          // the stored definition is a valid one
  })

  it('CONTROL: no shape, or one the chart does not draw, keeps the arrow at the bar', () => {
    expect(markerOf(undefined).plot.marker.shape).toBe('arrowUp')
    expect(markerOf('triangle').plot.marker.shape).toBe('arrowUp')
    expect('shape' in markerOf('triangle').meta).toBe(false)
  })

  it('the shapes are the chart\'s own list, and the lane is told them', () => {
    expect([...MARKER_SHAPES]).toEqual([...SCHEMA_SHAPES])
    for (const s of MARKER_SHAPES) expect(CONTRACT).toContain(`'${s}'`)
    expect(plotsFromScriptMeta({ outputs: { m: { type: 'marker', position: 'above', shape: 'square' } } },
      { above: { position: 'aboveBar', shape: 'arrowDown' } }).plots[0].marker.shape).toBe('square')
  })
})
