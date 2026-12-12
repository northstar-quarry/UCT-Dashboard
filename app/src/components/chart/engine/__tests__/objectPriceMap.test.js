import { describe, it, expect } from 'vitest'
import { drawingHost, drawingMaps, splitOverlay } from '../objectPriceMap.js'
import { toRenderState } from '../objectRenderState.js'
import { buildRuntimeIr } from '../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../runtime/lowerIr.js'
import { execute } from '../runtime/vm.js'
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
    const plain = { lines: [{ id: 1 }], labels: [], boxes: [], fills: [], tables: [], tradeMarkers: [] }
    expect(splitOverlay(plain)[0]).toBe(plain); expect(splitOverlay(plain)[1]).toBeNull()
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
