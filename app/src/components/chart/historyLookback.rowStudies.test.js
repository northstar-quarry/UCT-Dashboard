// (2026-12-29, chart/samePicture) THE BUILT-IN STUDIES THAT READ NOTHING BUT THEIR CHART'S OWN ROWS (historyLookback
// `rowStudyBack`): what they read back, and that everything else stays unknown.
//   RS1 each study's inputs here are the inputs the engine declares, with its defaults: one added there is unknown here
//       until named
//   RS2 the reach of each, and an input or a field not named: null
//   RS3 a board's settings: RSI over averages is unknown to the switch's floor and the date trim (no `studies`), and known
//       with it; a script, a server study, another symbol's line: null either way
//   RS4 the reach is enough: each study's value at the newest bar over exactly `back` rows and over ten times as many is
//       the same to a millionth of its price range
import { describe, it, expect } from 'vitest'
import { historyLookbackOf, rowStudyBack, ROW_STUDY_INPUTS } from './historyLookback'
import { mergeChartSettings } from './chartDefaults'
import { mergeSettingsOverride } from './instanceShape'
import { computeFor, getDefinition as defOf } from './engine/nativeRegistry'

const inst = (defId, inputs = {}, x = {}) => ({ instanceId: `t:${defId}`, defId, inputs, ...x })
const DEFAULTS = Object.fromEntries(Object.keys(ROW_STUDY_INPUTS).map((id) => [id, Object.fromEntries((defOf(id)?.inputs || []).map((i) => [i.key, i.default]))]))

describe('what a built-in study reads back', () => {
  it('RS1 the inputs and their defaults are the registry\'s own', () => {
    expect(Object.keys(ROW_STUDY_INPUTS).length).toBeGreaterThan(4)
    for (const [id, keys] of Object.entries(ROW_STUDY_INPUTS)) {
      const d = defOf(id)
      expect(d, `${id} is a definition`).toBeTruthy()
      expect(Object.keys(keys).sort(), id).toEqual(d.inputs.map((i) => i.key).sort())
      for (const [k, v] of Object.entries(keys)) if (v !== null) expect(d.inputs.find((i) => i.key === k).default, `${id}.${k}`).toBe(v)
    }
  })
  it('RS2 the reach, and what is not named', () => {
    expect(rowStudyBack(inst('bb', { period: 20, stdDev: 2, color: '#fff' }))).toBe(20)
    expect(rowStudyBack(inst('stoch', { kPeriod: 14, dPeriod: 3 }))).toBe(18)
    expect(rowStudyBack(inst('rsi', { period: 14 }))).toBeGreaterThan(14 * 10)
    expect(rowStudyBack(inst('rsi', { period: 14 }))).toBeLessThan(200)
    expect(rowStudyBack(inst('vwap', { color: '#fff' }), '5', 'rth')).toBe(78)
    expect(rowStudyBack(inst('vwap', { color: '#fff' }), '5', null), 'no session named').toBe(null)
    expect(rowStudyBack(inst('bb', { period: 20 }, { presentation: { offset: 5 } }))).toBe(25)
    expect(rowStudyBack(inst('rsi', { period: 14, timeframe: 'D' })), 'an input not named').toBe(null)
    expect(rowStudyBack(inst('rsi', { period: 14 }, { calculationTimeframe: 'D' })), 'a field not named').toBe(null)
    expect(rowStudyBack(inst('rsi', {})), 'no period stored: drawn with the definition\'s own').toBe(rowStudyBack(inst('rsi', { period: 14 })))
    expect(rowStudyBack(inst('rsi', { period: 0 }))).toBe(null)
    expect(rowStudyBack(inst('rsi', { period: 'x' }))).toBe(null)
    expect(rowStudyBack({ ...inst('rsi'), inputs: null })).toBe(null)
    for (const id of ['rsLine', 'rsRating', 'obv', 'dataSeries', 'constructor', 'toString']) expect(rowStudyBack(inst(id, { period: 5 })), id).toBe(null)
    expect(rowStudyBack(null)).toBe(null)
  })
  it('RS3 a board\'s settings, with and without `studies`', () => {
    const cs = (list) => mergeChartSettings({ indicatorInstances: list })
    const ask = (list, studies) => historyLookbackOf({ cs: cs(list), overlays: [{ type: 'SMA', period: 50 }], volumeMa: 20, tf: '5', session: 'rth', studies })
    const rsi = inst('rsi', { period: 14 }, { defVersion: 1, placement: { target: 'pane' } })
    expect(cs([rsi]).indicatorInstances.some((x) => x.defId === 'rsi'), 'NON-VACUITY: the merge keeps it').toBe(true)
    const averages = ask([])   // (what the merge's own averages and levels read)
    expect(averages).toBeGreaterThan(rowStudyBack(rsi))
    expect(ask([rsi]), 'the floor and the trim still cannot say').toBe(null)
    expect(ask([rsi], rowStudyBack)).toBe(averages)
    const slow = { ...rsi, inputs: { period: 50 } }
    expect(rowStudyBack(slow)).toBeGreaterThan(averages)
    expect(ask([slow], rowStudyBack), 'the longest of them').toBe(rowStudyBack(slow))
    expect(ask([rsi, inst('rsLine', {}, { defVersion: 1 })], rowStudyBack)).toBe(null)
    expect(ask([rsi, inst('cx:member', {}, { defVersion: 1 })], rowStudyBack)).toBe(null)
  })
  it('RS4 the rows it names are enough', () => {
    const N = 4000
    let p = 100
    let seed = 7
    const bars = Array.from({ length: N }, (_, i) => {
      seed = (seed * 16807) % 2147483647
      p *= 1 + ((seed / 2147483647) - 0.5) * 0.02
      return { t: 1.79e9 + i * 300, o: p, h: p * 1.004, l: p * 0.997, c: p * 1.001, v: 1000 + (seed % 900) }
    })
    const last = (def, rows, inputs) => {
      const cols = computeFor(def, rows, inputs)
      return Object.entries(cols).map(([k, c]) => [k, c[c.length - 1]]).filter(([, v]) => Number.isFinite(v))
    }
    let read = 0
    for (const id of Object.keys(ROW_STUDY_INPUTS)) {
      if (id === 'vwap') continue   // (one whole session by definition: its reset is chartDerived's own rail)
      const def = defOf(id), inputs = DEFAULTS[id], back = rowStudyBack(inst(id, inputs))
      expect(back, id).toBeGreaterThan(0)
      const deep = last(def, bars, inputs), cut = new Map(last(def, bars.slice(-(back + 1)), inputs))
      expect(deep.length, id).toBeGreaterThan(0)
      for (const [k, v] of deep) { read += 1; expect(Math.abs(v - cut.get(k)), `${id}.${k} over ${back} rows`).toBeLessThan(1e-3) }
    }
    expect(read).toBeGreaterThan(5)
  })

  it('RS5 a field without a value says nothing: a chart\'s own averages as the merge hands them over', () => {
    const own = mergeSettingsOverride(mergeChartSettings({}), { overlays: [5, 10, 20, 50].map((period) => ({ enabled: true, type: 'SMA', period })) })
    expect(Object.values(own.indicatorInstances[0]), 'NON-VACUITY: unset fields spelled out').toContain(undefined)
    const ask = (cs, studies) => historyLookbackOf({ cs, overlays: [], volumeMa: 0, tf: '60', session: 'extended', studies })
    expect(ask(own, rowStudyBack), 'the 52-week volume high is the longest').toBe(252)
    expect(ask({ ...own, volume: { ...own.volume, hvcEnabled: false } }, rowStudyBack)).toBe(50)
    expect(ask(own, null), 'the other callers read what they read').toBe(null)
    const with_ = (x) => ask({ ...own, indicatorInstances: [{ ...own.indicatorInstances[0], ...x }] }, rowStudyBack)
    expect(with_({ calculationTimeframe: 'D' }), 'a field with one still does').toBe(null)
    expect(with_({ somethingNew: 1 })).toBe(null)
  })
})
