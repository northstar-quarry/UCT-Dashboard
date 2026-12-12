import { describe, it, expect } from 'vitest'
import { drawingHost, drawingMaps, splitOverlay } from '../objectPriceMap.js'
import { paintObjects } from '../objectCanvas.js'
import { spreadLabels } from '../objectLabelSpread.js'
import { toRenderState } from '../objectRenderState.js'
import { buildRuntimeIr } from '../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../runtime/lowerIr.js'
import { execute } from '../runtime/vm.js'
import { upgradeKindOf } from '../../builder/memberPane/savedScriptUpgrade.js'
import { SCRIPT_ENGINE_VERSION, withEngineStamp } from '../scriptEngineVersion.js'
import { memberPaneDefinition } from '../../builder/memberPane/memberPaneDefinition.js'

const pane = (i) => ({ i, paneIndex: () => i })
/** A series in pane `i` whose scale puts price p at `top - p` from its own pane's top. */
const series = (i, top, visible = true) => { const p = pane(i); return { getPane: () => p, options: () => ({ visible }), priceScale: () => ({}), priceToCoordinate: (v) => top - v } }
const RECT = [{ top: 30, height: 400 }, { top: 440, height: 100 }, { top: 550, height: 90 }]
const rectOf = (p) => (p ? RECT[p.i] : null)

describe('which pane a drawing stands on', () => {
  const candles = series(0, 500)
  it('an indicator in its own pane places its drawings by its own series, from that pane\'s top, and keeps them inside it', () => {
    const rsi = series(1, 100); const m = drawingMaps([{ series: rsi }], candles, rectOf)
    expect(m.own.toY(70)).toBe(440 + 30); expect(m.own.band).toEqual(RECT[1])
    expect(m.over.toY(345)).toBe(30 + 155); expect(m.over.band).toEqual(RECT[0])
    expect(m.follow).toEqual([rsi, candles])
  })
  it('one on the price chart uses the candles, wherever the price pane sits', () => {
    const line = series(0, 7); const m = drawingMaps([{ series: line }], candles, rectOf)
    expect(m.own.toY(345)).toBe(30 + 155); expect(m.over).toBeNull(); expect(m.follow).toEqual([candles])
    expect(drawingMaps([], candles, () => null).own.toY(345)).toBe(155)
  })
  it('a shown series of that pane is read before a hidden one, and a hidden one before the candles', () => {
    const hidden = series(1, 1, false); const seen = series(1, 2)
    expect(drawingHost([{ series: hidden }, { series: seen }], candles)).toBe(seen)
    expect(drawingHost([{ series: hidden }], candles)).toBe(hidden)
  })
  it('a price the scale cannot place stays unplaced', () => {
    const s = series(1, 0); s.priceToCoordinate = () => null
    expect(drawingMaps([{ series: s }], candles, rectOf).own.toY(5)).toBeNull()
  })
})

describe('what asked for the price chart goes there', () => {
  const state = { lines: [{ id: 1, overlay: true }, { id: 2 }], labels: [{ id: 3 }], boxes: [{ id: 4, overlay: true }], polylines: [], fills: [{ id: 5, a: 1, b: 1 }, { id: 6, a: 2, b: 2 }], tables: [{}], tradeMarkers: [] }
  it('each drawing is in exactly one of the two, a fill beside its lines', () => {
    const [own, over] = splitOverlay(state); const ids = (s) => [s.lines, s.labels, s.boxes, s.fills].flat().map((o) => o.id)
    expect(ids(own)).toEqual([2, 3, 6]); expect(ids(over)).toEqual([1, 4, 5]); expect([own.tables.length, over.tables.length]).toEqual([1, 0])
  })
  it('a strategy\'s trade marks stand on the price chart; a state with neither is handed back as it is', () => {
    const [own, over] = splitOverlay({ ...state, tradeMarkers: [{ id: 'm' }] }); expect([own.tradeMarkers.length, over.tradeMarkers.length]).toEqual([0, 1])
    const [, only] = splitOverlay({ lines: [{ id: 1 }], labels: [], boxes: [], tradeMarkers: [{ id: 'm' }] }); expect(only.tradeMarkers).toHaveLength(1)
    const plain = { lines: [{ id: 1 }], labels: [], boxes: [], fills: [], tables: [], tradeMarkers: [] }
    expect(splitOverlay(plain)[0]).toBe(plain); expect(splitOverlay(plain)[1]).toBeNull()
  })
  it('the labels of an own pane have no candles to stand clear of, and stay inside that pane', () => {
    const bars = [{ h: 5, l: 1 }]
    const [own, over] = splitOverlay({ ...state, labelBars: bars }); expect([own.labelBars, over.labelBars]).toEqual([[], bars])
    expect(splitOverlay({ lines: [], labels: [{ id: 1 }], boxes: [], labelBars: bars })[0].labelBars).toEqual([])
    const two = [{ x0: 0, x1: 30, y0: 105, y1: 120, dir: -1 }, { x0: 10, x1: 40, y0: 105, y1: 120, dir: -1 }]
    expect(spreadLabels(two, { top: 0, height: 300 })[0].dy).toBe(-17)
    expect(spreadLabels(two, { top: 100, height: 300 })[0].dy).toBe(0)      // no room above inside the pane: it keeps its place
  })
  it('Pine\'s force_overlay reaches the drawing, true only, and only where it is written', () => {
    const src = (x) => `//@version=6\nindicator("t")\nr = ta.rsi(close,14)\nplot(r)\nif ta.crossunder(r, 40)\n    label.new(bar_index, low, "L"${x})\n    line.new(bar_index, low, bar_index + 1, low${x})\n    box.new(bar_index, high, bar_index + 1, low${x})\n`
    const props = (x) => { const r = memberPaneDefinition({ source: src(x), id: 'u_000000000001', name: 'x' }); expect(r.ok).toBe(true); return r.definition.objects.ops.filter((o) => o.k === 'create').map((o) => o.props.force_overlay) }
    expect(props(', force_overlay = true')).toEqual(Array(3).fill({ v: 'const', value: true }))
    expect(props(', force_overlay = false')).toEqual(Array(3).fill(undefined)); expect(props('')).toEqual(Array(3).fill(undefined))
  })
  it('…and the chart\'s own picture of it says so, for every family, in the run-in-full lane too', () => {
    const bars = [1, 2, 3].map((t) => ({ t: t * 86400, o: 1, h: 2, l: 1, c: 2, v: 1 }))
    const base = { line: { x1: 0, x2: 1, y1: 1, y2: 1 }, label: { x: 1, y: 1, text: 'a' }, box: { left: 0, right: 1, top: 2, bottom: 1 } }
    const live = (more) => Object.entries(base).map(([family, props], i) => ({ id: i + 1, family, props: { ...props, ...more } }))
    const of = (more) => { const s = toRenderState(live(more), { bars, tf: 'D' }); return [s.lines, s.labels, s.boxes].flat().map((o) => o.overlay) }
    expect(of({ force_overlay: true })).toEqual([true, true, true]); expect(of({})).toEqual([undefined, undefined, undefined])
  })
  it('a script saved before this is translated again, and its drawing keeps the price chart', () => {
    const source = '//@version=6\nindicator("t")\nr = ta.rsi(close,14)\nplot(r)\nif ta.crossunder(r, 40)\n    label.new(bar_index, low, "L", force_overlay=true)\n'
    const now = memberPaneDefinition({ source, id: 'u_000000000001', name: 'x' }).definition
    const row = (v) => ({ def_id: 'u_000000000001', version: 3, pine_source: source, definition: withEngineStamp(now, v) })
    expect(upgradeKindOf(row(105))).toBe('retranslate'); expect(upgradeKindOf(row(SCRIPT_ENGINE_VERSION))).not.toBe('retranslate')
    expect(SCRIPT_ENGINE_VERSION).toBeGreaterThan(105); expect(now.objects.ops[0].props.force_overlay).toEqual({ v: 'const', value: true })
  })
  it('…and the run-in-full lane carries it, named or in its place, true only', () => {
    const bars = [1, 2, 3].map((t) => ({ t: t * 86400, o: 1, h: 2, l: 1, c: 2, v: 1 }))
    const run = (body) => {
      const built = buildRuntimeIr(`//@version=6\nindicator("t")\n${body}`, { bars, inputs: {}, objectsInRun: true, tf: 'D', basePeriod: 'D' })
      expect(built.refusal).toBeUndefined()
      const program = lowerIrProgram(built.ir); const cols = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(bars.map((b) => b[k])))
      return execute(program, { bars: 3, series: cols, columns: program.columns, confirmed: true, barTimes: bars.map((b) => b.t) }).objects.finish().live.map((o) => o.props.force_overlay)
    }
    const at = (x) => `if barstate.islast\n    label.new(bar_index, low, "L"${x})\n    box.new(bar_index - 1, high, bar_index, low${x})\n`
    expect(run(at(', force_overlay = true'))).toEqual([true, true]); expect(run(at(', force_overlay = false'))).toEqual([undefined, undefined])
    expect(run('if barstate.islast\n    line.new(bar_index - 1, low, bar_index, high, xloc.bar_index, extend.none, color.red, line.style_solid, 1, true)\n')).toEqual([true])
  })
})

describe('the count says what stands in the pane, and nothing is painted outside it', () => {
  const band = { top: 100, height: 50 }
  const paint = (state, b = band) => {
    const calls = []; const ctx = new Proxy({}, { get: (_, k) => (k === 'measureText' ? (t) => ({ width: 6 * t.length }) : (...a) => calls.push([k, ...a])), set: () => true })
    const r = paintObjects(ctx, { boxes: [], lines: [], labels: [], fills: [], tables: [], ...state }, { timeToX: (t) => t, priceToY: (p) => p, width: 400, height: 300, rightInset: 50, ...(b ? { band: b } : {}) })
    return { r, n: (k) => calls.filter((c) => c[0] === k) }
  }
  const line = (id, x1, y1, x2, y2) => ({ id, x1, y1, x2, y2, color: '#fff', width: 1 })
  it('of the drawings whose time is in view, how many reach the pane: lines, labels, and a box over the whole of it', () => {
    expect(paint({ lines: [line(1, 10, 120, 90, 130), line(2, 10, 5, 90, 8), line(3, -900, 120, -800, 130), line(4, 10, -400, 90, 900)] }).r.inPane).toEqual({ time: 3, pane: 2 })
    const label = (id, x, y) => ({ id, x, y, yloc: 'price', text: 'a', style: 'label_left', color: '#123456', size: 'normal' })
    expect(paint({ labels: [label(1, -30, 120), label(2, 50, 120), label(3, 50, 4000)] }).r.inPane).toEqual({ time: 2, pane: 1 })
    const box = (id, top, bottom) => ({ id, left: 10, right: 60, top, bottom, bgcolor: '#123456', border_color: '#fff', border_width: 1 })
    expect(paint({ boxes: [box(1, 0, 300), box(2, 200, 290)] }).r.inPane).toEqual({ time: 2, pane: 1 })
  })
  it('everything is clipped to the pane, and a label with no price sits inside it', () => {
    const { n } = paint({ labels: [{ id: 1, x: 20, y: null, yloc: 'abovebar', text: 'x', style: 'none', size: 'small' }] })
    expect(n('rect')[0]).toEqual(['rect', 0, 100, 350, 50]); const y = n('fillText')[0][3]; expect(y).toBeGreaterThan(80); expect(y).toBeLessThan(115)
  })
  it('a host that names no pane gets the whole plot and no count', () => {
    const { r, n } = paint({ lines: [line(1, 10, 5, 90, 8)] }, null)
    expect(n('rect')[0]).toEqual(['rect', 0, 0, 350, 300]); expect(r.inPane).toBeUndefined()
  })
})
