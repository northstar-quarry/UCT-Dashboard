// (2026-12-17) A script's output keeps its own name on its legend chip (`plotName`), so a row that prints several values
// can say which is which (`legend/IndicatorChip.jsx`). Only the JavaScript lane (`compute.kind: 'script'`): every other
// definition's chips are what they were.
import { describe, it, expect } from 'vitest'
import { chipsFrom } from '../readout'

const def = (kind) => ({
  id: 'u_x', compute: { kind, fn: 'x' }, meta: { name: 'Keltner', shortName: 'Keltner' }, inputs: [],
  plots: [
    { key: 'up', label: 'Upper band', style: 'line', legend: { decimals: 2 } },
    { key: 'mid', label: 'Middle', style: 'line', legend: { decimals: 2 } },
    { key: 'same', label: 'Keltner', style: 'line', legend: { decimals: 2 } },
    { key: 'blank', label: '  ', style: 'line', legend: { decimals: 2 } },
  ],
})
const registryOf = (d) => (id) => (id === d.id ? d : null)
const chips = (d) => chipsFrom(d.plots.map((p, i) => ({ defId: d.id, plotKey: p.key, series: {}, lastValue: i + 1, instanceId: 'i1' })),
  new Map(), registryOf(d), () => ({}))

describe('a script output names its own legend value', () => {
  it('each chip carries its output name beside the indicator name', () => {
    const out = chips(def('script'))
    expect(out.map((c) => c.label)).toEqual(['Keltner', 'Keltner', 'Keltner', 'Keltner'])
    expect(out.map((c) => c.plotName)).toEqual(['Upper band', 'Middle', 'Keltner', undefined])
    // (2027-01-01) the one called what its indicator is called keeps its name: the row decides where it is printed (`leadName`)
  })
  it('⭐ (2026-12-30) a line named by its length is named at the length this copy is on', () => {
    const d = { ...def('script'), inputs: [{ key: 'len', type: 'int', default: 50 }] }
    d.plots = [{ key: 'up', label: 'EMA 50', style: 'line', legend: { decimals: 2 } }, { key: 'mid', label: 'Middle', style: 'line', legend: { decimals: 2 } }]
    const at = (inputs) => chipsFrom(d.plots.map((p, i) => ({ defId: d.id, plotKey: p.key, series: {}, lastValue: i + 1, instanceId: 'i1' })),
      new Map(), registryOf(d), () => inputs).map((c) => c.plotName)
    expect(at({ len: 20 })).toEqual(['EMA 20', 'Middle'])
    expect(at({ len: 50 })).toEqual(['EMA 50', 'Middle'])
  })
  it('the control: a definition of any other kind carries none', () => {
    for (const c of chips(def('ast'))) expect('plotName' in c).toBe(false)
  })
})
