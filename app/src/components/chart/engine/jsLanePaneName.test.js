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
