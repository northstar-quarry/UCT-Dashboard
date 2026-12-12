// One table hidden or moved by the member (`engine/drawnTables.js`), through the real binder, Pine's own tables.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { memberPaneDefinition } from '../../builder/memberPane/memberPaneDefinition'
import * as registry from '../nativeRegistry'
import { createBinder } from '../binder'
import { addInstance, setInstanceTable } from '../instanceControls'
import { mergeChartSettings } from '../../chartDefaults'
import { tablesDrawn, withTablesPlaced } from '../drawnTables'
import { createFakeChart } from './fakeChart'

beforeAll(() => { vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1') })
afterAll(() => { vi.unstubAllEnvs() })

const BARS = Array.from({ length: 10 }, (_, i) => ({ t: 1_700_000_000 + i * 86400, o: 100, h: 102, l: 98, c: 100 + i, v: 1000 }))
const SRC = ['//@version=5', 'indicator("t", overlay=true)', 'var a = table.new(position.top_right, 1, 1)',
  'var b = table.new(position.bottom_left, 1, 1)', 'if barstate.islast', '    table.cell(a, 0, 0, "A")', '    table.cell(b, 0, 0, "B")',
  'plot(close)'].join('\n')

function chart() {
  const door = memberPaneDefinition({ source: SRC, id: 'u_drawn-tables', name: 't' })
  expect(door.ok, door.reason).toBe(true)
  const def = registry.installUserDefinitions([door.definition]).installed[0]
  const fake = createFakeChart()
  const binder = createBinder({ chart: fake.chart, LWC: fake.LWC })
  const seen = []
  const layer = { set(state, sig) { seen.push({ at: state ? state.tables.map((t) => [t.cells[0].text, t.position]) : null, sig }) }, clear() {}, invalidate() {} }
  const draw = (cs) => {
    binder.sync({ enabled: true, cs, instances: cs.indicatorInstances.filter((i) => i.defId === def.id), registry, bars: BARS, tf: 'D',
      symbol: { ticker: 'SPY', exchange: 'NYSE Arca' }, newestBarIsForming: false, adjustTime: (t) => t, applyData: (s, d) => s.setData(d),
      plan: { fresh: true }, resolvePlacement: () => ({ paneIndex: 0, scaleId: 'right', scaleOptions: {} }), createObjectLayer: () => layer })
    return seen.at(-1)
  }
  const cs = addInstance(mergeChartSettings({}), def.id, registry)
  return { draw, cs, id: cs.indicatorInstances.find((i) => i.defId === def.id).instanceId, done: () => { binder.teardown(); registry.uninstallUserDefinition(def.id) } }
}

describe('one table hidden or moved', () => {
  it('⭐ hide, move and put back: the other table and the saved document never change', () => {
    const { draw, cs, id, done } = chart()
    try {
      const plain = draw(cs)
      expect(plain.at).toEqual([['A', 'top_right'], ['B', 'bottom_left']])
      expect(tablesDrawn(id)).toEqual(['bottom_left', 'top_right'])
      const moved = setInstanceTable(cs, id, 'top_right', 'position', 'middle_center')
      const m = draw(moved)
      expect(m.at).toEqual([['A', 'middle_center'], ['B', 'bottom_left']])
      expect(m.sig).not.toBe(plain.sig)                                   // a layer repaints on its signature
      const hidden = setInstanceTable(moved, id, 'top_right', 'hidden', true)
      expect(draw(hidden).at).toEqual([['B', 'bottom_left']])
      expect(tablesDrawn(id)).toEqual(['bottom_left', 'top_right'])       // a hidden table keeps its settings row
      const back = setInstanceTable(setInstanceTable(hidden, id, 'top_right', 'hidden', null), id, 'top_right', 'position', null)
      expect(draw(back)).toEqual(plain)
      expect(back.indicatorInstances).toEqual(cs.indicatorInstances)      // the defaults leave nothing stored
    } finally { done() }
  })

  it('the writer refuses what is no table, no place and no change', () => {
    const { cs, id, done } = chart()
    try {
      expect(setInstanceTable(cs, id, 'nowhere', 'hidden', true)).toBe(cs)
      expect(setInstanceTable(cs, id, 'top_right', 'position', 'nowhere')).toBe(cs)
      expect(setInstanceTable(cs, id, 'top_right', 'position', 'top_right')).toBe(cs)
      expect(setInstanceTable(cs, id, 'top_right', 'colour', 'red')).toBe(cs)
      expect(setInstanceTable(cs, 'gone', 'top_right', 'hidden', true)).toBe(cs)
    } finally { done() }
  })

  it('an instance with no choice hands the chart the very same picture', () => {
    const state = { tables: [{ position: 'top_left', cells: [{}] }] }
    expect(withTablesPlaced(state, { presentation: { dotSize: 'large' } })).toBe(state)
    expect(withTablesPlaced(state, null)).toBe(state)
  })
})
