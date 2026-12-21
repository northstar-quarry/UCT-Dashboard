// ⭐ (2026-12-20, N117 looks note N154) a JavaScript box from a bar to the same bar is that bar: drawn one bar wide,
// centred on it. It drew zero pixels wide, a faint tint on the candle. A box over two or more bars is unchanged, and a
// Pine box (which TradingView draws at zero width) never carries the mark.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import fs from 'fs'
import path from 'path'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import { definitionFromScript } from '../builder/authoring/jsScriptAnswer.js'
import { computeFor } from './nativeRegistry'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import { runtimeObjectsOf } from './runtime/runtimeObjects.js'
import { toRenderState } from './objectRenderState'
import { paintObjects } from './objectCanvas'
import './jsLane/install.js'

const ROOT = path.resolve(globalThis.process.cwd(), '..')
const BARS = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/js_drawings_parity.json'), 'utf8')).bars
let Q
beforeAll(async () => { Q = await loadSandbox(); await warmScriptLane() })
beforeEach(() => resetScriptColumns())

const SRC = (back) => `indicator({ pane: 'price', outputs: { c: { type: 'value' } }, compute(bar) {
  if (bar.index === bar.count - 1) bar.box('b', bar.index - 10, 120, bar.index - 10 + ${back}, 80, { bg: '#2962ff55' })
  return { c: bar.close } } })`
const stateOf = (src) => {
  const r = runScript(Q, src, { bars: BARS })
  const def = definitionFromScript({ source: src }, r.meta, { id: 'u_jsbox0001' })
  return toRenderState(runtimeObjectsOf(computeFor(def, BARS, {}, { newestBarIsForming: false })).live, { bars: BARS })
}
const fills = (rs) => {
  const out = []
  const ctx = new Proxy({}, { get: (_, k) => (k === 'measureText' ? () => ({ width: 10 }) : (...a) => { if (k === 'fillRect') out.push(a) }), set: () => true })
  // one bar = 1 day of time = 8 px here
  paintObjects(ctx, rs, { timeToX: (t) => t / 10800, priceToY: (p) => 500 - p, width: 1e13, height: 600 })
  return out
}

describe('a JavaScript box on one bar', () => {
  it('⭐ is that bar wide, centred on it', () => {
    const rs = stateOf(SRC(0))
    expect(rs.boxes[0].bar_wide).toBe(true)
    const [[x, , w]] = fills(rs)
    const bx = rs.boxes[0].left / 10800
    expect(w).toBeGreaterThan(0)
    expect(x + w / 2).toBeCloseTo(bx, 6)
  })

  it('⛔ CONTROL: a box over two bars is drawn edge to edge as before, unmarked', () => {
    const rs = stateOf(SRC(1))
    expect(rs.boxes[0].bar_wide).toBeUndefined()
    const [[x, , w]] = fills(rs)
    expect(x).toBeCloseTo(rs.boxes[0].left / 10800, 6)
    expect(x + w).toBeCloseTo(rs.boxes[0].right / 10800, 6)
  })
})
