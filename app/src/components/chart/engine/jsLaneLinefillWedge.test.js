// ⭐⭐ (2026-12-16, capability K021) "fill between them like a wedge". Two trend lines extended right cross, and the plain
// fill between them shaded on past the crossing as a crossed shape. `wedge: true` on bar.linefill stops the shading where
// the two lines meet: through the sandbox, the render state and the painter's own path.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import fs from 'fs'
import path from 'path'
import { loadSandbox, runScript, ScriptLaneError } from './jsLane/jsSandbox.js'
import { definitionFromScript } from '../builder/authoring/jsScriptAnswer.js'
import { computeFor } from './nativeRegistry'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import { runtimeObjectsOf } from './runtime/runtimeObjects.js'
import { toRenderState } from './objectRenderState'
import { paintObjects, crossingOf } from './objectCanvas'
import './jsLane/install.js'

const ROOT = path.resolve(globalThis.process.cwd(), '..')
const BARS = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/js_drawings_parity.json'), 'utf8')).bars
let Q
beforeAll(async () => { Q = await loadSandbox(); await warmScriptLane() })
beforeEach(() => resetScriptColumns())

// two lines from 20 bars back that converge and cross 10 bars back: 100 -> 80 and 60 -> 80 at the half-way bar
const SRC = (opts) => `indicator({ pane: 'price', outputs: { c: { type: 'value' } }, compute(bar) {
  if (bar.index === bar.count - 1) {
    const a = bar.index - 20
    bar.line('top', a, 100, bar.index, 60, { color: '#2962ff' })
    bar.line('bot', a, 60, bar.index, 100, { color: '#2962ff' })
    bar.linefill('w', 'top', 'bot', ${opts})
  }
  return { c: bar.close } } })`
const stateOf = (src) => {
  const r = runScript(Q, src, { bars: BARS })
  const def = definitionFromScript({ source: src }, r.meta, { id: 'u_jswedge001' })
  const objs = runtimeObjectsOf(computeFor(def, BARS, {}, { newestBarIsForming: false }))
  return toRenderState(objs.live, { bars: BARS })
}
/** The corners of every filled path the painter traced, in order. */
const filledPaths = (rs) => {
  const paths = []; let cur = null
  const ctx = new Proxy({}, { get: (_, k) => (k === 'measureText' ? () => ({ width: 10 }) : (...a) => {
    if (k === 'beginPath') cur = []
    else if ((k === 'moveTo' || k === 'lineTo') && cur) cur.push([a[0], a[1]])
    else if (k === 'fill' && cur) paths.push(cur)
  }), set: () => true })
  paintObjects(ctx, rs, { timeToX: (t) => t, priceToY: (p) => 500 - p, width: 1e13, height: 600 })
  return paths
}

describe('crossingOf', () => {
  it('names the point two segments cross at, between their ends only', () => {
    expect(crossingOf({ x1: 0, y1: 0, x2: 10, y2: 10 }, { x1: 0, y1: 10, x2: 10, y2: 0 })).toEqual({ x: 5, y: 5 })
    expect(crossingOf({ x1: 0, y1: 0, x2: 10, y2: 1 }, { x1: 0, y1: 10, x2: 10, y2: 9 })).toBeNull()       // would meet beyond the ends
    expect(crossingOf({ x1: 0, y1: 0, x2: 10, y2: 0 }, { x1: 0, y1: 5, x2: 10, y2: 5 })).toBeNull()        // parallel
    expect(crossingOf({ x1: 0, y1: 0, x2: 10, y2: 0 }, { x1: 0, y1: 5, x2: 10, y2: 0 })).toBeNull()        // meet AT an end: the plain shape is already a triangle
  })
})

describe('a wedge fill stops where its two lines meet', () => {
  it('⭐ THE CASE: wedge: true is carried to the chart, and the shaded shape is the triangle up to the crossing', () => {
    const rs = stateOf(SRC("{ color: '#2962ff22', wedge: true }"))
    expect(rs.fills).toHaveLength(1)
    expect(rs.fills[0].wedge).toBe(true)
    const shape = filledPaths(rs).find((p) => p.length === 3)
    expect(shape).toBeTruthy()
    const [start, meet, end] = shape
    expect(start[1]).toBe(400)                    // top line's start, price 100
    expect(end[1]).toBe(440)                      // bottom line's start, price 60
    expect(meet[1]).toBeCloseTo(420, 6)           // price 80, where they cross
    // half-way along: against the plain fill's far corner, which is the lines' other end
    const plain = filledPaths(stateOf(SRC("{ color: '#2962ff22' }"))).find((p) => p.length === 4)
    expect(plain[0][0]).toBe(start[0])
    expect((meet[0] - start[0]) / (plain[1][0] - start[0])).toBeCloseTo(0.5, 2)
  })
  it('⛔ CONTROL: without wedge the fill is the four-cornered shape it always was, and carries no wedge key', () => {
    const rs = stateOf(SRC("{ color: '#2962ff22' }"))
    expect('wedge' in rs.fills[0]).toBe(false)
    expect(filledPaths(rs).some((p) => p.length === 4)).toBe(true)
    expect(filledPaths(rs).some((p) => p.length === 3)).toBe(false)
  })
  it('wedge: false is the plain fill; a wedge that is not true or false is refused by name', () => {
    expect('wedge' in stateOf(SRC("{ color: '#2962ff22', wedge: false }")).fills[0]).toBe(false)
    let code = null
    try { runScript(Q, SRC("{ wedge: 'yes' }"), { bars: BARS }) } catch (e) { code = e instanceof ScriptLaneError ? e.code : String(e) }
    expect(code).toBe('script:object')
  })
  it('two lines that never cross between their ends are shaded whole, wedge or not', () => {
    const src = SRC("{ color: '#2962ff22', wedge: true }").replace("bar.index, 60, { color", "bar.index, 90, { color").replace("bar.index, 100, { color", "bar.index, 70, { color")
    expect(filledPaths(stateOf(src)).some((p) => p.length === 4)).toBe(true)
  })
})
