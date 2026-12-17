// A saved JavaScript indicator's pane says its name and value, tags its last value on the axis, and its stored document is
// left as it is (2026-12-12).
import { describe, it, expect, afterEach } from 'vitest'
import * as reg from './nativeRegistry'
import { legendChips } from './readout.js'
import { withScriptReadings } from './jsLane/scriptReadings.js'
import { legendRows } from '../legend/legendRows.js'
import { seriesOptionsForPlot } from './pool.js'
import { definitionFromScript } from '../builder/authoring/jsScriptAnswer.js'

const META = { name: 'Histogram slope', pane: 'own', inputs: {}, outputs: {
  slope: { type: 'line', label: 'Slope', color: '#9C27B0' }, zero: { type: 'hline', price: 0, label: 'Zero' },
  part: { type: 'value', label: 'Part' }, hit: { type: 'marker', label: 'Hit' } } }
const ID = 'u_0000000000aa'
const made = () => definitionFromScript({ source: 'indicator({})', name: 'Histogram slope' }, META, { id: ID })
const inst = { instanceId: 'i1', defId: ID, inputs: {} }
afterEach(() => reg.clearUserDefinitions())

describe('a JavaScript indicator in its own pane', () => {
  it('has a named row for its line, and none for its guide, its marker or a value it does not draw', () => {
    expect(reg.installUserDefinitions([made()]).errors).toEqual([])
    const chips = legendChips([], null, reg.getDefinition, [inst])
    expect(chips.map((c) => [c.plotKey, c.label])).toEqual([['slope', expect.stringContaining('Histogram slope')]])
  })
  it('twelve lines are one named row, the way a Pine script of twelve reads, not twelve rows', () => {
    const outputs = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`l${i}`, { type: 'line', label: `Line ${i}` }]))
    reg.installUserDefinitions([definitionFromScript({ source: 'indicator({})', name: 'Ribbon' }, { ...META, outputs }, { id: ID })])
    const rows = legendRows(legendChips([], null, reg.getDefinition, [inst]))
    expect([rows.length, rows[0].chip.label, rows[0].more.length]).toEqual([1, 'Ribbon', 11])
  })
  it('a line that asked to stay out of the legend stays out', () => {
    const d = made(); d.plots[0].legend = { hide: true }
    reg.installUserDefinitions([d])
    expect(legendChips([], null, reg.getDefinition, [inst])).toEqual([])
  })
  it('tags its last value on its own axis', () => {
    reg.installUserDefinitions([made()])
    const plot = reg.getDefinition(ID).plots[0]
    expect(seriesOptionsForPlot(plot, { lastValue: true }).lastValueVisible).toBe(true)
  })
  it('the stored document is not changed, and the same list installs as unchanged', () => {
    const d = made(); const before = JSON.stringify(d)
    reg.installUserDefinitions([d]); const first = reg.getDefinition(ID); const gen = reg.registryGeneration()
    reg.installUserDefinitions([d])
    expect(JSON.stringify(d)).toBe(before)
    expect(reg.getDefinition(ID)).toBe(first)
    expect(reg.registryGeneration()).toBe(gen)
    expect(withScriptReadings(d)).toBe(withScriptReadings(d))   // the installer's same-object check stays free
  })
})

// ⭐⭐ (2026-12-17, dev asks K002, K005, K007, J009, K025)
describe('a pane the indicator added, and a line drawn as dots', () => {
  const two = { ...META, pane: 'price', outputs: {
    ma: { type: 'line', label: 'Trend average' }, buy: { type: 'marker', label: 'Entry' },
    eq: { type: 'line', label: 'Equity', pane: 'own' }, dd: { type: 'line', label: 'Drawdown', pane: 'own' } } }
  const install = (meta, name = 'RSI pullback') =>
    reg.installUserDefinitions([definitionFromScript({ source: 'indicator({})', name }, meta, { id: ID })])
  it('⭐⭐ THE CASE: the added pane is named for its first line, the home pane for the indicator', () => {
    expect(install(two).errors).toEqual([])
    const chips = legendChips([], null, reg.getDefinition, [inst])
    expect(chips.map((c) => [c.plotKey, c.label])).toEqual([['ma', 'RSI pullback'], ['eq', 'Equity'], ['dd', 'Equity']])
    // each pane is still one row
    expect(legendRows(chips).map((r) => [r.chip.label, r.more.length])).toEqual([['RSI pullback', 0], ['Equity', 1]])
  })
  it('an indicator all in one pane keeps its own name on every line (control)', () => {
    install({ ...META, outputs: { a: { type: 'line', label: 'Fast', pane: 'own' }, b: { type: 'line', label: 'Slow', pane: 'own' } } })
    const rows = legendRows(legendChips([], null, reg.getDefinition, [inst]))
    expect(rows.map((r) => [r.chip.label, r.more.length])).toEqual([['RSI pullback', 1]])
  })
  it('an added pane whose first line the script did not label reads that output in words, as the settings do', () => {
    install({ ...META, pane: 'price', outputs: { ma: { type: 'line', label: 'Average' }, eq: { type: 'line', pane: 'own' } } })
    const chips = legendChips([], null, reg.getDefinition, [inst])
    expect(chips.map((c) => c.label)).toEqual(['RSI pullback', 'Eq'])
  })
  it('⭐⭐ a line drawn as a dot per bar has a row and a value; an event marker still has none', () => {
    install({ ...META, pane: 'price', outputs: { sar: { type: 'line', label: 'SAR', lineStyle: 'circles' }, flip: { type: 'marker', label: 'Flip' } } }, 'Parabolic SAR')
    const def = reg.getDefinition(ID)
    expect(def.plots.find((p) => p.key === 'sar')).toMatchObject({ style: 'markers', legend: { decimals: 2 } })
    expect(legendChips([], null, reg.getDefinition, [inst]).map((c) => [c.plotKey, c.label])).toEqual([['sar', 'Parabolic SAR']])
  })
  it('the same list still installs as unchanged', () => {
    const d = definitionFromScript({ source: 'indicator({})', name: 'RSI pullback' }, two, { id: ID })
    expect(withScriptReadings(d)).toBe(withScriptReadings(d))
    reg.installUserDefinitions([d]); const first = reg.getDefinition(ID); const gen = reg.registryGeneration()
    reg.installUserDefinitions([d])
    expect(reg.getDefinition(ID)).toBe(first)
    expect(reg.registryGeneration()).toBe(gen)
  })
})

// ⭐⭐ (2026-12-17) the pane's own title is a second naming surface (`readout.paneReadoutLabel`): measured on the real chart,
// naming the chip alone left the added pane reading the indicator's full name.
describe('the title over a pane the indicator added', () => {
  it('⭐⭐ THE CASE: reads the output drawn there, and the home pane still reads the indicator', async () => {
    const { paneReadoutLabel } = await import('./readout.js')
    const { partDefinitionsOf } = await import('./paneParts.js')
    const meta = { ...META, pane: 'price', outputs: { ma: { type: 'line', label: 'Trend average' }, eq: { type: 'line', label: 'Equity', pane: 'own' } } }
    reg.installUserDefinitions([definitionFromScript({ source: 'indicator({})', name: 'RSI pullback' }, meta, { id: ID })])
    const parts = partDefinitionsOf(reg.getDefinition(ID))
    const titles = parts.map((d) => {
      const chips = legendChips([], null, () => d, [{ instanceId: 'i1', defId: d.id, inputs: {} }])
      return paneReadoutLabel(chips[0], d, null)
    })
    expect(titles).toEqual(['RSI pullback', 'Equity'])
  })
  it('a pane named in the script as the indicator\'s own is the home pane, not an added one (control)', () => {
    // home is 'own' here: a line that says pane 'own' and one that says nothing are in the SAME pane
    const meta = { ...META, pane: 'own', outputs: { a: { type: 'line', label: 'Fast' }, b: { type: 'line', label: 'Slow', pane: 'own' } } }
    reg.installUserDefinitions([definitionFromScript({ source: 'indicator({})', name: 'RSI pullback' }, meta, { id: ID })])
    expect(legendChips([], null, reg.getDefinition, [inst]).map((c) => c.label)).toEqual(['RSI pullback', 'RSI pullback'])
  })
})


// ⭐⭐ (2026-12-17, dev asks K011, K016, K017, K021, K023, K026: "the legend shows only the indicator's name")
describe('a value the member reads in the legend and the chart does not draw', () => {
  const READS = { name: 'Gap fill odds', pane: 'price', inputs: {}, outputs: {
    lvl: { type: 'hline', price: 0, label: 'Zero' },
    rate: { type: 'value', legend: true, label: 'Fill rate', format: 'percent', decimals: 1 },
    cases: { type: 'value', legend: true, label: 'Cases', decimals: 0 },
    scratch: { type: 'value', label: 'Scratch' } } }
  const install = () => reg.installUserDefinitions([definitionFromScript({ source: 'indicator({})', name: 'Gap fill odds' }, READS, { id: ID })])
  it('⭐⭐ THE CASE: each reading has a row under its own name; a plain value still has none', () => {
    expect(install().errors).toEqual([])
    const chips = legendChips([], null, reg.getDefinition, [inst])
    expect(chips.map((c) => [c.plotKey, c.label, c.decimals])).toEqual([['rate', 'Fill rate', 1], ['cases', 'Cases', 0]])
    expect(legendRows(chips).map((r) => [r.chip.label, r.more.length])).toEqual([['Fill rate', 0], ['Cases', 0]])
  })
  it('its series draws no line, tags no axis and takes no part in the scale', () => {
    install()
    const plot = reg.getDefinition(ID).plots.find((p) => p.key === 'rate')
    const o = seriesOptionsForPlot(plot, { lastValue: true })
    expect([o.lineVisible, o.lastValueVisible, o.priceLineVisible]).toEqual([false, false, false])
    expect(o.autoscaleInfoProvider()).toBeNull()
  })
  it('CONTROL: a drawn line beside it keeps its line and its part in the scale', () => {
    reg.installUserDefinitions([definitionFromScript({ source: 'indicator({})', name: 'x' }, { ...READS, outputs: { ...READS.outputs, ma: { type: 'line', label: 'Average' } } }, { id: ID })])
    const o = seriesOptionsForPlot(reg.getDefinition(ID).plots.find((p) => p.key === 'ma'), { lastValue: true })
    expect(o.lineVisible).toBe(true)
  })
})
