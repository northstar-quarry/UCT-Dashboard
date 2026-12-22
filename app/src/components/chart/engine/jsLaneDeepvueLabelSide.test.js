// ⭐⭐ (2026-12-22, read off Deepvue's own charts beside ours) A PORTED DEEPVUE LABEL STANDS ON DEEPVUE'S SIDE OF ITS POINT.
// Deepvue's `labelStyle` names the side the BODY is on: `label_down` is below the point with its pointer up. Pine's name,
// and this chart's own, says which way the pointer faces: `label_down` is above the point. The Deepvue layer passed the
// word through, so every directional label stood on the wrong side. Seen on Deepvue: down, up, left, right, upper_right;
// the other three corners follow the same rule. Through the sandbox, the render state and the canvas's own calls.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import { definitionFromScript } from '../builder/authoring/jsScriptAnswer.js'
import { computeFor } from './nativeRegistry'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import { runtimeObjectsOf } from './runtime/runtimeObjects.js'
import { toRenderState } from './objectRenderState'
import { paintObjects } from './objectCanvas'
import './jsLane/install.js'

const DAY = 86400
const BARS = Array.from({ length: 30 }, (_, i) => ({ t: 1700006400 + i * DAY, o: 100, h: 102, l: 98, c: 101, v: 1000 }))
const PRICE = 100
let Q
beforeAll(async () => { Q = await loadSandbox(); await warmScriptLane() })
beforeEach(() => resetScriptColumns())

const deepvue = (compute, outputs = '{}') => `var __dvH = { name: "Sides", pane: "price", timeframes: [], symbols: [], reqs: {  } };
globalThis.__dvDef = { name: 'Sides', panel: 'overlay', params: {}, outputs: ${outputs},
  compute(bar) { ${compute} } };
indicator(deepvue(function () { return globalThis.__dvDef; }, __dvH));`
const dvLabel = (o, key = 'labelStyle') => deepvue(`if (bar.isLast) bar.label(bar.index, ${PRICE}, 'Hi', { ${key}: ${JSON.stringify(o.style)}, color: '#333333', offsetX: ${o.dx || 0}, offsetY: ${o.dy || 0} }); return {}`)

const stateOf = (src) => {
  const r = runScript(Q, src, { bars: BARS })
  expect(r.error || null).toBeNull()
  const def = definitionFromScript({ source: src }, r.meta, { id: 'u_dvside0001' })
  return toRenderState(runtimeObjectsOf(computeFor(def, BARS, {}, { newestBarIsForming: false })).live, { bars: BARS })
}
/** Where the painter put a state's one label: its body from the point [left, right, up, down], and whether its pointer touches the point. */
const drawn = (rs, dx = 0, dy = 0) => {
  const X = 300 + dx, Y = 300 + dy
  let body = null; const pts = []
  const ctx = new Proxy({}, { get: (_, k) => (k === 'measureText' ? () => ({ width: 20 }) : (...a) => {
    if (k === 'fillRect' && !body) body = a
    if (k === 'moveTo' || k === 'lineTo') pts.push(a)
  }), set: () => true })
  paintObjects(ctx, rs, { timeToX: () => 300, priceToY: () => 300, width: 600, height: 600 })
  const [x, y, w, h] = body
  return { x: x + w <= X ? 'left' : x >= X ? 'right' : 'middle', y: y + h <= Y ? 'above' : y >= Y ? 'below' : 'middle',
    touches: pts.some(([px, py]) => Math.abs(px - X) < 0.01 && Math.abs(py - Y) < 0.01) }
}
const side = (src, dx, dy) => { const d = drawn(stateOf(src), dx, dy); return [d.x, d.y, d.touches] }

describe("a Deepvue label's body stands on the side its word names, its pointer on the point", () => {
  it.each([
    ['up', 'middle', 'above'], ['down', 'middle', 'below'], ['left', 'left', 'middle'], ['right', 'right', 'middle'],
    ['upper_right', 'right', 'above'], ['upper_left', 'left', 'above'], ['lower_right', 'right', 'below'], ['lower_left', 'left', 'below'],
  ])('label_%s: %s, %s', (word, x, y) => {
    expect(side(dvLabel({ style: `label_${word}` }))).toEqual([x, y, true])
    expect(side(dvLabel({ style: `label_${word}` }, 'style'))).toEqual([x, y, true])
  })
  it('a nudge keeps its sign: right and down are right and down', () => {
    const s = stateOf(dvLabel({ style: 'label_up', dx: 6, dy: -16 }))
    expect(s.labels[0]).toMatchObject({ offset_x: 6, offset_y: -16 })
    expect(drawn(s, 6, -16)).toEqual({ x: 'middle', y: 'above', touches: true })
  })
  it('centre, none and a word nobody knows are as they were, and no style is the chart\'s own default', () => {
    const style = (st) => stateOf(dvLabel({ style: st })).labels[0].style
    expect([style('label_center'), style('none'), style('label_sideways')]).toEqual(['label_center', 'none', 'none'])
    const bare = deepvue(`if (bar.isLast) bar.label(bar.index, ${PRICE}, 'Hi', { color: '#333333' }); return {}`)
    expect(stateOf(bare).labels[0].style).toBe('label_down')
  })
  it("CONTROL: the chart's own bar.label and a Pine label keep Pine's sides", () => {
    const own = (st) => `indicator({ pane: 'price', outputs: { c: { type: 'value' } }, compute(bar) {
      if (bar.index === bar.count - 1) bar.label('l', bar.index, ${PRICE}, 'Hi', { style: '${st}', color: '#333333' })
      return { c: bar.close } } })`
    const pine = (st) => { const d = drawn(toRenderState([{ id: 1, family: 'label', props: { x: 29, y: PRICE, yloc: 'price', text: 'Hi', style: `label_${st}`, color: '#333333' } }], { bars: BARS, tf: 'D' })); return [d.x, d.y, d.touches] }
    for (const [st, x, y] of [['up', 'middle', 'below'], ['down', 'middle', 'above'], ['left', 'right', 'middle'], ['right', 'left', 'middle'], ['upper_right', 'left', 'below']]) {
      expect(side(own(st)), `bar.label ${st}`).toEqual([x, y, true])
      expect(pine(st), `Pine ${st}`).toEqual([x, y, true])
    }
  })
  it('a DECLARED label output keeps its word, as it did: no Deepvue picture shows its side', () => {
    const src = deepvue(`return bar.isLast ? { note: 'Hi', note_y: ${PRICE} } : {}`, "{ note: { type: 'label', color: '#333333', style: 'label_down' } }")
    expect(stateOf(src).labels[0].style).toBe('label_down')
  })
})
