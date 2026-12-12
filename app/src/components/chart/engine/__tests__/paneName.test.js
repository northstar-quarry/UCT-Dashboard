import { describe, it, expect } from 'vitest'
import { legendChips, PANE_NAME_KEY } from '../readout.js'

const def = (more) => ({ id: 'u_abc', meta: { name: 'RSI line', shortName: 'RSI line' }, placement: { target: 'pane' }, plots: [{ key: 'rsi', style: 'line', hidden: true }, { key: 'ob', style: 'hlines', levels: [70] }], ...more })
const chips = (d, inst = {}) => legendChips([], null, (id) => (id === d.id ? d : null), [{ instanceId: 'i1', defId: d.id, inputs: {}, ...inst }])

describe('an indicator that only draws is named in its own pane', () => {
  it('with its name and no value', () => {
    const c = chips(def()); expect(c).toHaveLength(1)
    expect(c[0]).toMatchObject({ plotKey: PANE_NAME_KEY, instanceId: 'i1', label: 'RSI line', text: 'RSI line', value: null, hidden: false, computed: true })
  })
  it('one whose only plots are hidden by design is not read as switched off', () => {
    const c = chips(def({ plots: [{ key: 'value', label: 'RSI line', style: 'line', hidden: true, legend: { decimals: 2 } }] }))
    expect(c.map((x) => [x.plotKey, x.hidden])).toEqual([[PANE_NAME_KEY, false]])
  })
  it('hidden, it keeps the name to be shown again from', () => {
    const c = chips(def(), { hidden: true }); expect(c[0].hidden).toBe(true); expect('computed' in c[0]).toBe(false)
  })
  it('not on the price chart, not for one of UCT\'s own, and not where a plot speaks for itself or says to say nothing', () => {
    expect(chips(def({ placement: { target: 'price' } }))).toEqual([]); expect(chips(def(), { placement: { target: 'price' } })).toEqual([])
    expect(chips(def({ id: 'levels' }))).toEqual([])
    const p = (legend) => chips(def({ plots: [{ key: 'v', style: 'line', legend }] })).map((c) => c.plotKey)
    expect(p({ decimals: 2 })).toEqual(['v']); expect(p({ hide: true })).toEqual([])
  })
  it('a removed one, and one this timeframe leaves out, have none', () => {
    expect(chips(def(), { deleted: true })).toEqual([]); expect(chips(def(), { hiddenBy: 'timeframe' })).toEqual([])
  })
})
