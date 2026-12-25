// A script that COMPUTES with `chart.bg_color` / `chart.fg_color` (engine 153, `objectTheme.withChartColours`): it is computed for the
// colours of the chart it is on. TradingView's manual (concepts/chart-information): the two are the chart's own background and the
// foreground that reads on it. Expected values are the hex digits' own numbers, written out here.
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest'
import { paste, walk, openDoor, closeDoor } from './memberDoorRun.js'
import { chartThemeOf, withChartColours, readsThemeValue } from '../../objectTheme.js'
import { createBinder } from '../../binder.js'
import { createFakeChart } from '../../__tests__/fakeChart.js'
import * as nativeRegistry from '../../nativeRegistry.js'
import { __setNeighborFramesForTests } from '../../../neighborFrames.js'

beforeAll(openDoor)
afterAll(closeDoor)
afterEach(() => __setNeighborFramesForTests(null))

const BARS = walk(29, 40)
const DARK = { textColor: '#C0C4CC', background: '#131722' }
const LIGHT = { textColor: '#0F0F0F', background: '#FFFFFF' }
const pine = (body, v = 6) => `//@version=${v}\nindicator("t", overlay = true)\n${body}\n`
const on = (settings) => (def) => withChartColours({ defId: def.id, inputs: {} }, def, chartThemeOf(settings)).inputs
const last = (body, settings, v) => {
  const r = paste(pine(`var zz = array.new_float(0)\narray.push(zz, ${body})\nplot(array.get(zz, 0))`, v), { bars: BARS, inputs: settings ? on(settings) : undefined })
  expect(r.ok, r.reason).toBe(true)
  const col = r.plots.find((p) => p.some(Number.isFinite))
  return col ? col[col.length - 1] : null
}

describe('the numbers of the chart\'s own colours', () => {
  it.each([
    ['its channels', 'color.r(chart.bg_color) * 1000000 + color.g(chart.bg_color) * 1000 + color.b(chart.bg_color)', 19023034, 255255255],
    ['through a name', 'color.r(bg) + color.g(bg) + color.b(bg) < 384 ? 1 : 2', 1, 2],
    ['compared with a colour', 'chart.bg_color == color.white ? 1 : 2', 2, 1],
    ['compared from the other side', '#131722 != chart.bg_color ? 1 : 2', 2, 1],
    ['asked whether it is there', 'na(chart.bg_color) ? 1 : 2', 2, 2],
    ['the foreground that reads on it', 'color.r(chart.fg_color)', 192, 15],
  ])('%s', (_what, x, dark, light) => {
    const src = x.includes('(bg)') ? x.replaceAll('bg', 'chart.bg_color') : x
    expect(last(src, DARK)).toBe(dark)
    expect(last(src, LIGHT)).toBe(light)
  })
  it('a name bound to it, read by a function', () => {
    const body = (s) => paste(pine('lum(color c) => color.r(c) + color.g(c) + color.b(c)\nbg = chart.bg_color\nvar zz = array.new_float(0)\nzz.push(lum(bg))\nplot(zz.get(0))'), { bars: BARS, inputs: on(s) }).plots[0][39]
    expect([body(DARK), body(LIGHT)]).toEqual([76, 765])
  })
  it('a label written in the ink its test of the background picks, and a gradient that ends in the background', () => {
    const src = pine('dark = color.r(chart.bg_color) < 128\nif barstate.islast\n    label.new(bar_index, high, "x", textcolor = dark ? #111111 : #222222, color = color.from_gradient(50, 0, 100, #000000, chart.bg_color))')
    const ink = (s) => JSON.stringify(paste(src, { bars: BARS, inputs: on(s) }).objects)
    expect(ink(DARK)).toMatch(/#111111/i)
    expect(ink(LIGHT)).toMatch(/#222222/i)
    expect(ink(LIGHT)).toMatch(/#808080|#7F7F7F/i)
  })
  it('⛔ told no colours (a scan, an alert) or on a gradient background, the read stops by name', () => {
    expect(last('color.r(chart.bg_color)')).toBe(null)
    expect(last('color.r(chart.bg_color)', { ...DARK, bgMode: 'gradient' })).toBe(null)
  })
})

describe('who is handed them', () => {
  it('a script that only paints with them keeps its instance: a theme change draws it again without computing it', () => {
    expect(readsThemeValue('plot(close, color = chart.fg_color)')).toBe(false)
    const inst = { defId: 'x', inputs: { n: 1 } }
    expect(withChartColours(inst, { compute: { source: 'plot(close, color = chart.fg_color)' } }, chartThemeOf(DARK))).toBe(inst)
  })
  it('one that computes with them has one object per chart colour, its own settings kept', () => {
    const def = { compute: { source: 'x = color.r(chart.bg_color)' } }
    const inst = { defId: 'x', inputs: { n: 1 } }
    const a = withChartColours(inst, def, chartThemeOf(DARK))
    expect(a.inputs).toEqual({ n: 1, 'chart.fg_color': '#C0C4CC', 'chart.bg_color': '#131722' })
    expect(withChartColours(inst, def, chartThemeOf(DARK))).toBe(a)
    expect(withChartColours(inst, def, chartThemeOf(LIGHT)).inputs['chart.bg_color']).toBe('#FFFFFF')
    expect(inst.inputs).toEqual({ n: 1 })
  })
  it('the chart hands its own to every compute it asks, and computes again when they change', () => {
    const { def } = paste(pine('var zz = array.new_float(0)\nzz.push(color.r(chart.bg_color))\nplot(zz.get(0))'), { bars: BARS })
    const given = []
    const registry = { ...nativeRegistry, computeFor: (d, b, inputs, ctx) => { given.push(inputs['chart.bg_color']); return nativeRegistry.computeFor(d, b, inputs, ctx) } }
    const fake = createFakeChart()
    const binder = createBinder({ chart: fake.chart, LWC: fake.LWC })
    const inst = { instanceId: 'a', defId: def.id, inputs: {}, hidden: false }
    const sync = (cs) => binder.sync({ enabled: true, registry, instances: [inst], bars: BARS, sym: 'AAPL', tf: 'D', cs, adjustTime: (t) => t, plan: { fresh: true },
      applyData: (s, d) => s && d && s.setData(d), resolvePlacement: () => ({ paneIndex: 1, scaleId: 'a' }) })
    sync(DARK)
    sync(LIGHT)
    expect([...new Set(given)]).toEqual(['#131722', '#FFFFFF'])
  })
  it('and to a row computed ahead for a switch, so the switch finds it', () => {
    __setNeighborFramesForTests(true)
    const own = nativeRegistry.getDefinition('rsi')
    const def = { ...own, compute: { ...own.compute, runtimeObjects: { source: 'x = color.r(chart.bg_color)' } } }
    const given = []
    const registry = { ...nativeRegistry, getDefinition: (id) => (id === 'rsi' ? def : nativeRegistry.getDefinition(id)),
      computeFor: (d, b, inputs, ctx) => { given.push(inputs['chart.bg_color']); return nativeRegistry.computeFor(own, b, {}, ctx) } }
    const fake = createFakeChart()
    const binder = createBinder({ chart: fake.chart, LWC: fake.LWC })
    const T = (n, t0) => walk(31, n).map((b, i) => ({ ...b, t: t0 + i * 86400 }))
    binder.sync({ enabled: true, registry, instances: [{ instanceId: 'a', defId: 'rsi', inputs: {}, hidden: false }], bars: T(60, 1_700_000_000), sym: 'AAA', tf: 'D', cs: LIGHT,
      adjustTime: (t) => t, plan: { fresh: true }, applyData: (s, d) => s && d && s.setData(d), resolvePlacement: () => ({ paneIndex: 1, scaleId: 'a' }) })
    given.length = 0
    for (const _ of binder.prepare({ bars: T(80, 1_690_000_000), sym: 'BBB' })) { /* drain */ }
    expect(given).toEqual(['#FFFFFF'])
  })
})
