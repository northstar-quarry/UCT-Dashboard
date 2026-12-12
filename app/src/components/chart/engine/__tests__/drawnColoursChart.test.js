// Every colour a script draws, changed on one chart (`engine/drawnColours.js`), through the real binder on the SAME bars:
// a pick that waited for the next bar would fail here.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { memberPaneDefinition } from '../../builder/memberPane/memberPaneDefinition'
import * as registry from '../nativeRegistry'
import { createBinder } from '../binder'
import { addInstance, setInstanceDrawn, setInstanceDrawnColor } from '../instanceControls'
import { mergeChartSettings } from '../../chartDefaults'
import { createFakeChart } from './fakeChart'

const { fills } = vi.hoisted(() => ({ fills: [] }))
vi.mock('../fillPrimitive', async (importOriginal) => {
  const real = await importOriginal()
  return { ...real, createFillPrimitive: (init) => { const p = real.createFillPrimitive(init); return { primitive: p.primitive, setOptions: (o) => { fills.push(o); p.setOptions(o) } } } }
})

beforeAll(() => { vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1') })
afterAll(() => { vi.unstubAllEnvs() })

const GREEN = '#089981'
const RED = '#F23645'
const BLUE = '#0000FF'
const BARS = Array.from({ length: 10 }, (_, i) => ({ t: 1_700_000_000 + i * 86400, o: 100, h: 112, l: 98, c: i % 2 ? 101 + i : 99, v: 1000 }))
const SRC = ['//@version=5', 'indicator("t", overlay=true)', 'up = close > open',
  'plot(close, "Line", color = up ? #089981 : #F23645)',
  'barcolor(up ? #089981 : na)',
  'a = plot(high, "Top", display = display.none)', 'b = plot(low, "Bottom", display = display.none)', 'fill(a, b, color = up ? #08998140 : #F2364540)',
  'if barstate.islast', '    label.new(bar_index, high, "A", color = #089981, textcolor = #F23645)', '    line.new(bar_index[3], low, bar_index, high, color = #089981)'].join('\n')

function chart() {
  const door = memberPaneDefinition({ source: SRC, id: 'u_drawn-colours', name: 't' })
  expect(door.ok, door.reason).toBe(true)
  const def = registry.installUserDefinitions([door.definition]).installed[0]
  const fake = createFakeChart()
  const binder = createBinder({ chart: fake.chart, LWC: fake.LWC })
  const layers = []
  const layer = { set(state, sig) { if (layers.at(-1)?.sig !== sig) layers.push({ state, sig }) }, clear() {}, invalidate() {} }
  let candles = null
  const up = (v) => (typeof v === 'string' ? v.toUpperCase() : v)
  const draw = (cs) => {
    const from = fake.calls.length
    fills.length = 0
    binder.sync({ enabled: true, cs, instances: cs.indicatorInstances.filter((i) => i.defId === def.id), registry, bars: BARS, tf: 'D',
      symbol: { ticker: 'SPY', exchange: 'NYSE Arca' }, newestBarIsForming: false, adjustTime: (t) => t,
      applyData: (s, d) => s.setData(d), setBarColours: (m) => { candles = m },
      plan: { fresh: true }, resolvePlacement: () => ({ paneIndex: 0, scaleId: 'right', scaleOptions: {} }), createObjectLayer: () => layer })
    const at = layers.at(-1).state
    return { fill: [...new Set(fills.flatMap((f) => f.colors || []).map(up).filter((c) => typeof c === 'string'))].sort(), candles: candles ? [...new Set([...candles.values()].map(up))] : [], line: fake.calls.slice(from).filter((c) => c.method === 'setData').map((c) => c.args[0]).map((d) => [...new Set(d.map((p) => up(p.color)).filter(Boolean))].sort()).filter((c) => c.length),
      label: at.labels.map((l) => [up(l.color), up(l.textcolor)]), lines: at.lines.map((l) => [up(l.color), l.width]) }
  }
  const cs = addInstance(mergeChartSettings({}), def.id, registry)
  return { def, draw, cs, id: cs.indicatorInstances.find((i) => i.defId === def.id).instanceId, done: () => { binder.teardown(); registry.uninstallUserDefinition(def.id) } }
}

describe('a band its script draws between two hidden lines, alone on the price chart', () => {
  it('takes the chosen colour, and is gone when switched off', () => {
    const src = ['//@version=5', 'indicator("band", overlay=true)', 'a = plot(high, "Top", display = display.none)', 'b = plot(low, "Bottom", display = display.none)',
      'fill(a, b, color = close > open ? #08998140 : #F2364540)'].join('\n')
    const door = memberPaneDefinition({ source: src, id: 'u_drawn-band', name: 'band' })
    expect(door.ok, door.reason).toBe(true)
    const def = registry.installUserDefinitions([door.definition]).installed[0]
    const fake = createFakeChart()
    const binder = createBinder({ chart: fake.chart, LWC: fake.LWC })
    const up = (v) => (typeof v === 'string' ? v.toUpperCase() : v)
    const price = fake.chart.addSeries(fake.LWC.CandlestickSeries, {})
    const draw = (cs) => {
      fills.length = 0
      binder.sync({ enabled: true, cs, instances: cs.indicatorInstances.filter((i) => i.defId === def.id), registry, bars: BARS, tf: 'D',
        symbol: { ticker: 'SPY', exchange: 'NYSE Arca' }, newestBarIsForming: false, adjustTime: (t) => t, applyData: (s, d) => s.setData(d),
        priceSeries: () => price, targetOf: () => 'price',
        plan: { fresh: true }, resolvePlacement: () => ({ paneIndex: 0, scaleId: 'right', scaleOptions: {} }), createObjectLayer: () => ({ set() {}, clear() {}, invalidate() {} }) })
      return [...new Set(fills.flatMap((f) => f.colors || []).map(up).filter((c) => typeof c === 'string'))].sort()
    }
    try {
      const cs = addInstance(mergeChartSettings({}), def.id, registry)
      const id = cs.indicatorInstances.find((i) => i.defId === def.id).instanceId
      const band = def.plots.find((p) => p.fill).key
      expect(draw(cs)).toEqual([`${GREEN}40`, `${RED}40`])
      expect(draw(setInstanceDrawnColor(cs, id, band, GREEN, BLUE))).toEqual([`${BLUE}40`, `${RED}40`])
      expect(draw(setInstanceDrawn(cs, id, band, 'hidden', true))).toEqual([])
    } finally { binder.teardown(); registry.uninstallUserDefinition(def.id) }
  })
})

describe('a colour changed on one chart is what the chart draws', () => {
  it('⭐ the line\'s, a label\'s and a drawn line\'s, at once and on the same bars; put back, the first picture', () => {
    const { def, draw, cs, id, done } = chart()
    try {
      const document = JSON.stringify(def)
      const first = draw(cs)
      expect(first.line).toEqual([[GREEN, RED]])
      expect(first.label).toEqual([[GREEN, RED]])
      expect(first.candles).toEqual([GREEN])
      expect(first.lines).toEqual([[GREEN, 1]])
      const key = def.plots[0].key
      let next = setInstanceDrawnColor(cs, id, key, GREEN, BLUE)
      expect(draw(next)).toEqual({ ...first, line: [[BLUE, RED]] })
      next = setInstanceDrawnColor(next, id, 'paint:0', GREEN, RED)
      expect(draw(next).candles).toEqual([RED])
      expect(draw(setInstanceDrawn(next, id, 'paint:0', 'hidden', true)).candles).toEqual([])
      const band = def.plots.find((p) => p.fill).key
      expect(first.fill).toEqual([`${GREEN}40`, `${RED}40`])
      expect(draw(setInstanceDrawnColor(next, id, band, GREEN, BLUE)).fill).toEqual([`${BLUE}40`, `${RED}40`])
      expect(draw(setInstanceDrawn(next, id, band, 'hidden', true)).fill).toEqual([])
      next = setInstanceDrawnColor(next, id, 'label', GREEN, BLUE)
      expect(draw(next).label).toEqual([[BLUE, RED]])
      next = setInstanceDrawn(next, id, 'line', 'width', 3)
      expect(draw(next).lines).toEqual([[GREEN, 3]])
      expect(draw(setInstanceDrawn(next, id, 'label', 'hidden', true)).label).toEqual([])
      expect(draw(cs)).toEqual(first)
      expect(JSON.stringify(def)).toBe(document)
    } finally { done() }
  })
})
