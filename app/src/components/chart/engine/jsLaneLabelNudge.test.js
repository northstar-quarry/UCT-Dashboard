// ⭐ (2026-12-19, gap census DRW-07 / DRW-05 / DRW-10) a JavaScript label's pixel nudge, centre and corner styles and bold
// weight reach the painter: through the sandbox, the render state and the canvas's own calls. A nudge moves the label's
// text by exactly that many screen pixels and nothing else; a label without one is drawn where it always was.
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

const SRC = (opts) => `indicator({ pane: 'price', outputs: { c: { type: 'value' } }, compute(bar) {
  if (bar.index === bar.count - 1) bar.label('l', bar.index - 5, 100, 'Hi', ${opts})
  return { c: bar.close } } })`
const stateOf = (src) => {
  const r = runScript(Q, src, { bars: BARS })
  const def = definitionFromScript({ source: src }, r.meta, { id: 'u_jsnudge001' })
  return toRenderState(runtimeObjectsOf(computeFor(def, BARS, {}, { newestBarIsForming: false })).live, { bars: BARS })
}
/** Every text the painter wrote: [text, x, y, font]. */
const texts = (rs) => {
  const out = []; let font = ''
  const ctx = new Proxy({}, { get: (_, k) => (k === 'measureText' ? () => ({ width: 10 }) : (...a) => {
    if (k === 'fillText') out.push([a[0], a[1], a[2], font])
  }), set: (_, k, v) => { if (k === 'font') font = v; return true } })
  paintObjects(ctx, rs, { timeToX: (t) => t, priceToY: (p) => 500 - p, width: 1e13, height: 600 })
  return out.filter((t) => t[0] === 'Hi')
}

describe('a JavaScript label\'s look reaches the painter', () => {
  it('⭐ a nudge moves its text by exactly that many pixels', () => {
    const [plain] = texts(stateOf(SRC("{ style: 'center' }")))
    const [moved] = texts(stateOf(SRC("{ style: 'center', offsetX: 6, offsetY: -4 }")))
    expect(plain).toBeTruthy()
    expect(moved[1] - plain[1]).toBe(6)
    expect(moved[2] - plain[2]).toBe(-4)
  })

  it('⭐ bold reaches the font, and a centre style is carried', () => {
    const rs = stateOf(SRC("{ style: 'upper_left', bold: true }"))
    expect(rs.labels[0]).toMatchObject({ style: 'label_upper_left', text_formatting: 'bold' })
    expect(texts(rs)[0][3]).toMatch(/^bold /)
  })

  it('⛔ CONTROL: a nudge outside -200..200 is refused by name', () => {
    expect(() => runScript(Q, SRC('{ offsetX: 500 }'), { bars: BARS })).toThrow(/offsetX is a number of pixels from -200 to 200/)
  })
})

// ⭐⭐ (2027-01-01, style_heavy-012) a small pill-shaped label was drawn as a square box: no option could round one
describe('pill: true rounds the whole end of a label', () => {
  const shapes = (rs) => {
    const out = []
    const ctx = new Proxy({}, { get: (_, k) => (k === 'measureText' ? () => ({ width: 40 }) : (...a) => {
      if (k === 'fillRect' || k === 'roundRect') out.push([k, ...a])
    }), set: () => true })
    paintObjects(ctx, rs, { timeToX: (t) => t, priceToY: (p) => 500 - p, width: 1e13, height: 600 })
    return out
  }
  it('the same box as a square label, its corners half its height', () => {
    const [square] = shapes(stateOf(SRC("{ style: 'center', color: '#26a69a' }")))
    const [pill, ...rest] = shapes(stateOf(SRC("{ style: 'center', color: '#26a69a', pill: true }")))
    expect(square[0]).toBe('fillRect')
    expect(pill).toEqual(['roundRect', ...square.slice(1), square[4] / 2])
    expect(rest).toEqual([])
  })
})
