// A fill between two lines a script DRAWS, switched off on one chart (`drawnColours.js::fillThing`), through the real
// binder: the shading goes, both lines stay; switched back on, it is drawn again.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { memberPaneDefinition } from '../../builder/memberPane/memberPaneDefinition'
import * as registry from '../nativeRegistry'
import { createBinder } from '../binder'
import { addInstance, setInstanceDrawn } from '../instanceControls'
import { fillThing } from '../drawnColours'
import { mergeChartSettings } from '../../chartDefaults'
import { createFakeChart } from './fakeChart'

const { fills } = vi.hoisted(() => ({ fills: [] }))
vi.mock('../fillPrimitive', async (importOriginal) => {
  const real = await importOriginal()
  return { ...real, createFillPrimitive: (init) => { const p = real.createFillPrimitive(init); return { primitive: p.primitive, setOptions: (o) => { fills.push(o); p.setOptions(o) } } } }
})

beforeAll(() => { vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1') })
afterAll(() => { vi.unstubAllEnvs() })

const BARS = Array.from({ length: 12 }, (_, i) => ({ t: 1_700_000_000 + i * 86400, o: 100, h: 112, l: 98, c: i % 2 ? 101 + i : 99, v: 1000 }))
const SRC = ['//@version=5', 'indicator("two", overlay=true)', 'pa = plot(high, "Top", color.green)', 'pb = plot(low, "Bottom", color.red)',
  'fill(pa, pb, color = close > open ? #08998140 : #F2364540)'].join('\n')

describe('a fill between two drawn lines', () => {
  it('⭐ switched off on this chart it is gone and both lines are still drawn; switched on, it is back', () => {
    const door = memberPaneDefinition({ source: SRC, id: 'u_drawn-linefill', name: 'two' })
    expect(door.ok, door.reason).toBe(true)
    const def = registry.installUserDefinitions([door.definition]).installed[0]
    const fake = createFakeChart()
    const binder = createBinder({ chart: fake.chart, LWC: fake.LWC })
    const draw = (cs) => {
      const from = fake.calls.length
      fills.length = 0
      binder.sync({ enabled: true, cs, instances: cs.indicatorInstances.filter((i) => i.defId === def.id), registry, bars: BARS, tf: 'D',
        symbol: { ticker: 'SPY', exchange: 'NYSE Arca' }, newestBarIsForming: false, adjustTime: (t) => t, applyData: (s, d) => s.setData(d),
        plan: { fresh: true }, resolvePlacement: () => ({ paneIndex: 0, scaleId: 'right', scaleOptions: {} }), createObjectLayer: () => ({ set() {}, clear() {}, invalidate() {} }) })
      const calls = fake.calls.slice(from)
      return { shaded: fills.length, detached: calls.filter((c) => c.method === 'detachPrimitive').length, lines: calls.filter((c) => c.method === 'setData' && c.args[0].length).length }
    }
    try {
      const cs = addInstance(mergeChartSettings({}), def.id, registry)
      const id = cs.indicatorInstances.find((i) => i.defId === def.id).instanceId
      const host = def.plots.find((p) => p.fill && p.hidden !== true)
      expect(host, 'the fill is declared on a line the script draws').toBeTruthy()
      const first = draw(cs)
      expect(first.shaded).toBeGreaterThan(0)
      expect(first.lines).toBe(2)
      const off = draw(setInstanceDrawn(cs, id, fillThing(host.key), 'hidden', true))
      expect(off.shaded).toBe(0)
      expect(off.detached).toBe(1)
      expect(draw(cs).shaded).toBeGreaterThan(0)
      // control: another thing switched off leaves this fill as it was
      expect(draw(setInstanceDrawn(cs, id, 'paint:0', 'hidden', true)).shaded).toBeGreaterThan(0)
    } finally { binder.teardown(); registry.uninstallUserDefinition(def.id) }
  })
})
