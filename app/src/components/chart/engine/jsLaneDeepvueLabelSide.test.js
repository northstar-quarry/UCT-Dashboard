// ⭐⭐ (2026-12-22, read off Deepvue's own charts beside ours) A PORTED DEEPVUE LABEL STANDS ON DEEPVUE'S SIDE OF ITS POINT.
// Deepvue's `labelStyle` names the side the BODY is on: `label_down` is below the point with its pointer up. Pine's name,
// and this chart's own, says which way the pointer faces: `label_down` is above the point. The Deepvue layer passed the
// word through, so every directional label stood on the wrong side. Seen on Deepvue: down, up, left, right, upper_right;
// the other three corners follow the same rule. Through the sandbox, the render state and the canvas's own calls.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import { definitionFromScript } from '../builder/authoring/jsScriptAnswer.js'
import * as registry from './nativeRegistry'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import { runtimeObjectsOf } from './runtime/runtimeObjects.js'
import { toRenderState } from './objectRenderState'
import { paintObjects, LABEL_GEOMETRY, portedGeometry } from './objectCanvas'
import { createBinder } from './binder'
import { addInstance, setInstanceLabelSpacing } from './instanceControls'
import { mergeChartSettings } from '../chartDefaults'
import { createFakeChart } from './__tests__/fakeChart'
import { EDGE_PAD } from './objectLabelSpread.js'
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
  return toRenderState(runtimeObjectsOf(registry.computeFor(def, BARS, {}, { newestBarIsForming: false })).live, { bars: BARS })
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

// ⭐⭐ (2026-12-22, Deepvue 768) "658.52", `label_down` at a swing high, was pushed past the candles under it and read beside
// the 520 price. On Deepvue a label stays at its point, over the candles, and only another label moves it.
describe("a ported Deepvue label does not avoid candles", () => {
  const IX = new Map(BARS.map((b, i) => [b.t, i]))
  const FALL = BARS.map((b, i) => ({ ...b, h: 300 - 4 * i, l: 240 - 4 * i, o: 290 - 4 * i, c: 250 - 4 * i }))   // 60 px candles, falling away
  /** The labels' boxes on the chart, as [text, x, top, bottom] in the order drawn, through the binder and the painter. */
  const onChart = (src, { spacing = true, texts = false, plot = 500 } = {}) => {
    const r = runScript(Q, src, { bars: FALL })
    expect(r.error || null).toBeNull()
    const def = registry.installUserDefinitions([definitionFromScript({ source: src }, r.meta, { id: 'u_dvside0002' })]).installed[0]
    const fake = createFakeChart(); let state = null
    const binder = createBinder({ chart: fake.chart, LWC: fake.LWC })
    try {
      let cs = addInstance(mergeChartSettings({}), def.id, registry)
      const id = cs.indicatorInstances.find((i) => i.defId === def.id).instanceId
      if (!spacing) cs = setInstanceLabelSpacing(cs, id, false)
      binder.sync({ enabled: true, cs, instances: cs.indicatorInstances.filter((i) => i.defId === def.id), registry, bars: FALL, tf: 'D',
        symbol: { ticker: 'AMD', exchange: 'NASDAQ' }, newestBarIsForming: false, adjustTime: (t) => t, applyData: (s, d) => s.setData(d),
        plan: { fresh: true }, resolvePlacement: () => ({ paneIndex: 0, scaleId: 'right', scaleOptions: {} }),
        createObjectLayer: () => ({ set(s) { state = s }, clear() {}, invalidate() {} }) })
    } finally { binder.teardown(); registry.uninstallUserDefinition(def.id) }
    const rects = []; const words = []; const at = []
    const ctx = new Proxy({}, { get: (_, k) => (k === 'measureText' ? (t) => ({ width: t.length * 6 }) : (...a) => {
      if (k === 'fillRect' && a[2] > 2) rects.push(a)                 // (a 1 px rectangle is the line joining a moved body to its point)
      if (k === 'fillText') { words.push(a[0]); at.push(a) }
    }), set: () => true })
    paintObjects(ctx, state, { timeToX: (t) => IX.get(t) * 14, priceToY: (p) => 400 - p, width: plot, height: 400 })
    if (texts) return at
    return rects.map((a, i) => [words[i], a[0], a[1], a[1] + a[3]])
  }
  const at = (calls) => deepvue(`if (bar.isLast) { ${calls} } return {}`)
  const DOWN = "{ labelStyle: 'label_down', color: '#333333' }"
  const Y = 400 - (300 - 4 * 10)                                          // the high of bar 10
  const g = portedGeometry(10)                                            // a label that names no size (Deepvue 73)
  const mine = LABEL_GEOMETRY.normal                                      // the chart's own script's, and Pine's

  it("768's shape: a label under a high, over the candles, keeps its normal pointer distance", () => {
    const [[, , top, bottom]] = onChart(at(`bar.label(10, ${300 - 4 * 10}, '658.52', ${DOWN})`))
    expect([top - Y, bottom - Y]).toEqual([g.pointerV, g.pointerV + g.bodyH])
    const [[, , bare]] = onChart(at(`bar.label(10, ${300 - 4 * 10}, '', ${DOWN})`))      // a bubble with no words too
    expect(bare - Y).toBe(g.pointerV)
  })
  it("CONTROL: the chart's own label in the same place still moves off the candles", () => {
    const [[, , top]] = onChart(`indicator({ pane: 'price', outputs: { c: { type: 'value' } }, compute(bar) {
      if (bar.index === bar.count - 1) bar.label('l', 10, ${300 - 4 * 10}, '658.52', { style: 'up', color: '#333333' })
      return { c: bar.close } } })`)
    expect(Math.abs(top - (Y + g.pointerV))).toBeGreaterThan(20)
  })
  it('two that would overlap are both readable, each moved half the overlap, on the side each was given; spacing off leaves them', () => {
    const src = at(`bar.label(10, 260, 'one', ${DOWN}); bar.label(11, 256, 'two', ${DOWN})`)
    const [one, two] = onChart(src); const half = (g.bodyH + 2 - 4) / 2
    expect(two[2]).toBeGreaterThanOrEqual(one[3])                         // apart, in price order
    expect(one[2] - (400 - 260 + g.pointerV)).toBe(-half)                 // 4 px apart, a gap of 2: the rest of a body's height, half each
    expect(two[2] - (400 - 256 + g.pointerV)).toBe(half)
    const off = onChart(src, { spacing: false })
    expect(off.map((b) => b[2])).toEqual([400 - 260 + g.pointerV, 400 - 256 + g.pointerV])
  })
  it('one cut off by the plot\'s left edge comes in whole, at its own height; spacing off leaves it', () => {
    const src = at(`bar.label(0, 300, 'a long label', ${DOWN})`)
    const [[, x, top]] = onChart(src)
    expect([x, top]).toEqual([EDGE_PAD, 400 - 300 + g.pointerV])
    expect(onChart(src, { spacing: false })[0][1]).toBeLessThan(0)
  })
  it('one that stands clear of the others does not move, wherever the candles are', () => {
    const boxes = onChart(at(`bar.label(3, 288, 'a', ${DOWN}); bar.label(12, 252, 'b', { labelStyle: 'label_up', color: '#333333' }); bar.label(22, 150, 'c', ${DOWN})`))
    expect(boxes.map((b) => b[2])).toEqual([400 - 288 + g.pointerV, 400 - 252 - g.pointerV - g.bodyH, 400 - 150 + g.pointerV])
  })

  // ⭐⭐ (2026-12-22, Deepvue 23: "$197.53" drawn above its bar and "-26.0%" on the candles; both belong under its low) A
  // LABEL WITH NO VISIBLE BODY IS TEXT THE SCRIPT PLACED: it stays where it was put, and no other label moves for it.
  describe('a ported label with no visible body stays where the script puts it', () => {
    const clear = (dy, more = "labelStyle: 'label_center'", color = "'#00000000'") => `{ ${more}, color: ${color}, textColor: '#ffffff', offsetY: ${dy} }`
    const put = (y, dy) => 400 - y + dy + g.bodyH / 2 + g.centredTop - g.bodyH / 2        // a centred body's text top
    const putMine = (y, dy) => put(y, dy) - g.centredTop + mine.centredTop
    const ys = (src, o) => onChart(src, { texts: true, ...o }).map(([t, , y]) => [t, y])

    it('two at one point, each nudged by its own offset (23): both exact', () => {
      expect(ys(at(`bar.label(10, 200, '$197.53', ${clear(9)}); bar.label(10, 200, '-26.0%', ${clear(23)})`)))
        .toEqual([['$197.53', put(200, 9)], ['-26.0%', put(200, 23)]])
    })
    it.each(['#00000000', 'transparent', 'rgba(0,0,0,0)', 'rgba(12, 34, 56, 0)'])('a clear colour written %s', (c) => {
      expect(ys(at(`bar.label(10, 200, 'a', ${clear(0, undefined, `'${c}'`)}); bar.label(10, 200, 'b', ${clear(5, undefined, `'${c}'`)})`)))
        .toEqual([['a', put(200, 0)], ['b', put(200, 5)]])
    })
    it('754: two above one bar with a pointer nobody sees, 14 px apart; and two of style none', () => {
      const up = (dy) => clear(dy, "labelStyle: 'label_up'", "'rgba(0,0,0,0)'")
      const [a, b] = ys(at(`bar.label(10, 200, '+123%', ${up(-2)}); bar.label(10, 200, '65.8K', ${up(-16)})`))
      expect([a[1], b[1]]).toEqual([put(200, -2) - g.pointerV - g.bodyH / 2, put(200, -16) - g.pointerV - g.bodyH / 2])
      expect(ys(at(`bar.label(10, 200, 'P', ${clear(0, "labelStyle: 'none'", "'#ff0000'")}); bar.label(10, 200, 'R1', ${clear(4, "labelStyle: 'none'", "'#ff0000'")})`)))
        .toEqual([['P', 200 + g.centredTop], ['R1', 204 + g.centredTop]])
    })
    it('one over a boxed label moves neither; two boxed ones are still set apart, as if it were not there', () => {
      const boxed = (y, t) => `bar.label(10, ${y}, '${t}', { labelStyle: 'label_center', color: '#333333' })`
      expect(ys(at(`${boxed(200, 'box')}; bar.label(10, 200, 'text', ${clear(3)})`))).toEqual([['box', put(200, 0)], ['text', put(200, 3)]])
      const both = ys(at(`${boxed(200, 'one')}; bar.label(10, 198, 'text', ${clear(0)}); ${boxed(196, 'two')}`))
      expect(both).toEqual([['one', put(200, -(g.bodyH - 2) / 2)], ['text', put(198, 0)], ['two', put(196, (g.bodyH - 2) / 2)]])
      expect(both.filter(([t]) => t !== 'text')).toEqual(ys(at(`${boxed(200, 'one')}; ${boxed(196, 'two')}`)))
    })
    // (2026-12-22, Deepvue 754: "108.9M" and "87.7M", over the tallest volume bars, ran off the top of their pane)
    const pair = (y, a, b) => at(`bar.label(10, ${y}, '87.7M', ${clear(a)}); bar.label(10, ${y}, '+96%', ${clear(b)})`)
    const edge = 400 - EDGE_PAD - g.px
    it.each([['a centred body', "labelStyle: 'label_center'", (y) => y], ["754's, above its point", "labelStyle: 'label_up'", (y) => y - g.pointerV - g.bodyH / 2],
      ['no body at all', "labelStyle: 'none'", (y) => y]])('a pair cut by the top of the pane comes in whole, by the least it takes, its own spacing kept: %s', (_, how, mid) => {
      const src = at(`bar.label(10, 395, '87.7M', ${clear(-16, how)}); bar.label(10, 395, '+96%', ${clear(-2, how)})`)
      expect(ys(src, { spacing: false })[0]).toEqual(['87.7M', mid(5 - 16) + g.centredTop])      // where the script put it: cut
      expect(ys(src)).toEqual([['87.7M', EDGE_PAD], ['+96%', EDGE_PAD + 14]])
    })
    it('and by the bottom', () => {
      expect(ys(pair(5, 2, 16))).toEqual([['87.7M', edge - 14], ['+96%', edge]])
    })
    it('one that ends right at the edge is not cut, and does not move; a pixel lower it is', () => {
      const dy = 400 - g.px - put(5, 0)                                    // its text ends on the pane's last pixel (23's '-29.5%')
      expect(ys(at(`bar.label(10, 5, 'x', ${clear(dy)})`))).toEqual([['x', 400 - g.px]])
      expect(ys(at(`bar.label(10, 5, 'x', ${clear(dy + 1)})`))).toEqual([['x', edge]])
      const up = -put(395, 0)
      expect(ys(at(`bar.label(10, 395, 'x', ${clear(up)})`))).toEqual([['x', 0]])
      expect(ys(at(`bar.label(10, 395, 'x', ${clear(up - 1)})`))).toEqual([['x', EDGE_PAD]])
    })
    it('two lines in one label come in with both', () => {
      const [[, a], [, b]] = ys(at(`bar.label(10, 398, 'a\\nb', ${clear(-10)})`))
      expect(a).toBeCloseTo(EDGE_PAD, 6)
      expect(b).toBeCloseTo(EDGE_PAD + g.pitch, 6)
    })
    it('its point off the pane, above, below or to the side: where the script puts it, nothing sticks to an edge', () => {
      expect(ys(pair(401, -16, -2))).toEqual([['87.7M', put(401, -16)], ['+96%', put(401, -2)]])
      expect(ys(pair(-1, 2, 16))).toEqual([['87.7M', put(-1, 2)], ['+96%', put(-1, 16)]])
      expect(ys(at(`bar.label(10, 395, 'x', ${clear(-16)})`), { plot: 100 })).toEqual([['x', put(395, -16)]])
      expect(ys(at(`bar.label(10, 395, 'x', ${clear(-16)})`), { plot: 150 })).toEqual([['x', EDGE_PAD]])
    })
    it('only the labels of that point move: not one at another price or bar, nor a boxed one at the same point', () => {
      const got = Object.fromEntries(ys(at(`bar.label(10, 395, 'cut', ${clear(-16)}); bar.label(10, 380, 'under', ${clear(0)}); bar.label(11, 395, 'beside', ${clear(4)});
        bar.label(10, 395, 'box', { labelStyle: 'label_center', color: '#333333', offsetY: 40 })`)))
      expect(got).toEqual({ cut: EDGE_PAD, under: put(380, 0), beside: put(395, 4), box: put(395, 40) })
    })
    it('a boxed one cut by the top is not brought in, nor a clear one of the chart\'s own script', () => {
      expect(ys(at("bar.label(10, 398, 'box', { labelStyle: 'label_center', color: '#333333', offsetY: -10 })"))).toEqual([['box', put(398, -10)]])
      expect(ys(`indicator({ pane: 'price', outputs: { c: { type: 'value' } }, compute(bar) {
        if (bar.index === bar.count - 1) bar.label('a', 10, 398, 'a', { style: 'center', color: '#00000000', offsetY: -10 })
        return { c: bar.close } } })`)).toEqual([['a', putMine(398, -10)]])
    })
    it('a faint body is a body: spaced', () => {
      const [a, b] = ys(at(`bar.label(10, 200, 'a', ${clear(0, undefined, "'#33333301'")}); bar.label(10, 200, 'b', ${clear(4, undefined, "'#33333301'")})`))
      expect(Math.abs(b[1] - a[1])).toBe(g.bodyH + 2)
    })
    it("CONTROL: the chart's own script, the same two labels, is spaced as it was", () => {
      const [a, b] = ys(`indicator({ pane: 'price', outputs: { c: { type: 'value' } }, compute(bar) {
        if (bar.index === bar.count - 1) { bar.label('a', 10, 200, 'a', { style: 'center', color: '#00000000', offsetY: 9 }); bar.label('b', 10, 200, 'b', { style: 'center', color: '#00000000', offsetY: 23 }) }
        return { c: bar.close } } })`)
      expect(b[1] - a[1]).toBe(mine.bodyH + 2)
      expect([a[1], b[1]]).toEqual([putMine(200, 9) - 6, putMine(200, 23) + 6])
    })
  })
  // ⭐⭐ (2026-12-22, read off Deepvue: 140's "S1" stands ON its line, its capitals centred on it, from the line's first
  // pixel; 591's crosses are centred on their high less 12 px and their low plus 12, and on their vertical line)
  describe('a ported label of style none, one line of text, is centred on its point', () => {
    const none = (more = '') => `{ labelStyle: 'none', color: '#00000000', textColor: '#ff9800'${more} }`
    const drawn = (src) => onChart(src, { texts: true })
    const own = (style, text = "'S1'") => `indicator({ pane: 'price', outputs: { c: { type: 'value' } }, compute(bar) {
      if (bar.index === bar.count - 1) bar.label('a', 10, 200, ${text}, { style: '${style}', color: '#00000000' })
      return { c: bar.close } } })`

    it('140 and 591: up and down, with and without an offset, and across by its own textAlign', () => {
      expect(drawn(at(`bar.label(10, 200, 'S1', ${none(", textAlign: 'left'")})`))).toEqual([['S1', 140, 200 + g.centredTop]])
      expect(drawn(at(`bar.label(10, 200, 'x', ${none(', offsetY: -12')}); bar.label(20, 200, 'x', ${none(', offsetY: 12')})`)))
        .toEqual([['x', 140, 188 + g.centredTop], ['x', 280, 212 + g.centredTop]])
    })
    it('where the same text in a clear centred body stands', () => {
      expect(drawn(at(`bar.label(10, 200, 'S1', ${none()})`))[0][2]).toBe(drawn(at(`bar.label(10, 200, 'S1', { labelStyle: 'label_center', color: '#00000000' })`))[0][2])
    })
    it('two lines stand as they did, ending at the point: no Deepvue picture shows one', () => {
      expect(drawn(at(`bar.label(10, 200, 'a\\nb', ${none()})`)).map((a) => a[2])).toEqual([200 + g.noneTop - g.pitch, 200 + g.noneTop])
    })
    it("CONTROL: the chart's own script's and a Pine script's end at the point, as they did", () => {
      expect(drawn(own('none')).map((a) => a[2])).toEqual([200 + mine.noneTop])
      const words = []
      const ctx = new Proxy({}, { get: (_, k) => (k === 'measureText' ? () => ({ width: 20 }) : (...a) => { if (k === 'fillText') words.push(a) }), set: () => true })
      const pine = toRenderState([{ id: 1, family: 'label', props: { x: 29, y: PRICE, yloc: 'price', text: 'S1', style: 'none', color: '#00000000' } }], { bars: BARS, tf: 'D' })
      paintObjects(ctx, pine, { timeToX: () => 300, priceToY: () => 300, width: 600, height: 600 })
      expect(words).toEqual([['S1', 300, 300 + mine.noneTop]])
    })
  })
})
