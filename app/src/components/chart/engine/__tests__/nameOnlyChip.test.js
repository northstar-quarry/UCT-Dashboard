import { describe, it, expect } from 'vitest'
import { legendChips, NAME_ONLY_KEY } from '../readout.js'

const def = (more) => ({ id: 'u_abc', meta: { name: 'RSI line', shortName: 'RSI line' }, placement: { target: 'pane' }, plots: [{ key: 'rsi', style: 'line', hidden: true }, { key: 'ob', style: 'hlines', levels: [70] }], ...more })
const chips = (d, inst = {}) => legendChips([], null, (id) => (id === d.id ? d : null), [{ instanceId: 'i1', defId: d.id, inputs: {}, ...inst }])

describe('an indicator that only draws is listed by name', () => {
  it('with its name and no value', () => {
    const c = chips(def()); expect(c).toHaveLength(1)
    expect(c[0]).toMatchObject({ plotKey: NAME_ONLY_KEY, instanceId: 'i1', label: 'RSI line', text: 'RSI line', value: null, hidden: false, computed: true })
  })
  it('one whose only plots are hidden by design is not read as switched off', () => {
    const c = chips(def({ plots: [{ key: 'value', label: 'RSI line', style: 'line', hidden: true, legend: { decimals: 2 } }] }))
    expect(c.map((x) => [x.plotKey, x.hidden])).toEqual([[NAME_ONLY_KEY, false]])
  })
  it('hidden, it keeps the name to be shown again from', () => {
    const c = chips(def(), { hidden: true }); expect(c[0].hidden).toBe(true); expect('computed' in c[0]).toBe(false)
  })
  it('on the price chart too, whatever it draws', () => {
    const price = { placement: { target: 'price' } }
    expect(chips(def(price)).map((c) => c.label)).toEqual(['RSI line'])
    for (const more of [{ plots: [] }, { plots: [], paints: [{ kind: 'bgcolor' }] }, { plots: [{ key: 'm', style: 'markers' }] }, { plots: [{ key: 'k', style: 'candles' }] }])
      expect(chips(def({ ...price, ...more })).map((c) => c.label), JSON.stringify(more)).toEqual(['RSI line'])
  })
  it('not for one of UCT\'s own, and not where a plot speaks for itself or says to say nothing', () => {
    expect(chips(def({ id: 'levels' }))).toEqual([])
    const p = (legend) => chips(def({ plots: [{ key: 'v', style: 'line', legend }] })).map((c) => c.plotKey)
    expect(p({ decimals: 2 })).toEqual(['v']); expect(p({ hide: true })).toEqual([])
  })
  it('a removed one, and one this timeframe leaves out, have none', () => {
    expect(chips(def(), { deleted: true })).toEqual([]); expect(chips(def(), { hiddenBy: 'timeframe' })).toEqual([])
  })
})

describe('two with one name are told apart', () => {
  const list = (defs, insts) => legendChips([], null, (id) => defs.find((d) => d.id === id) || null, insts || defs.map((d, i) => ({ instanceId: `i${i}`, defId: d.id, inputs: {} }))).map((c) => c.text)
  const js = { ...def(), id: 'u_js', compute: { kind: 'script' } }
  const pine = { ...def(), id: 'u_pine', compute: { kind: 'ast' }, meta: { ...def().meta, recurrenceOrigin: 'pine' } }
  it('by what they are written in', () => {
    expect(list([js, pine])).toEqual(['RSI line (JavaScript)', 'RSI line (Pine)'])
    expect(list([js, { ...pine, id: 'u_run', compute: { kind: 'runtime' }, meta: def().meta }, { ...js, id: 'u_f', compute: { kind: 'ast' } }])).toEqual(['RSI line (JavaScript)', 'RSI line (Pine)', 'RSI line (formula)'])
  })
  it('by number where that is the same, and one plotting beside one drawing', () => {
    expect(list([js, { ...js, id: 'u_js2' }])).toEqual(['RSI line #1', 'RSI line #2'])
    expect(list([js, { ...pine, plots: [{ key: 'a', style: 'line', legend: { decimals: 2 } }] }])).toEqual(['RSI line (JavaScript)', 'RSI line (Pine)'])
  })
  it('two copies of one drawing indicator too; one alone keeps its name', () => {
    expect(list([js], [{ instanceId: 'a', defId: 'u_js', inputs: {} }, { instanceId: 'b', defId: 'u_js', inputs: {} }])).toEqual(['RSI line #1', 'RSI line #2'])
    expect(list([js])).toEqual(['RSI line'])
  })
  it('copies that differ in a setting say the setting, hidden or not', () => {
    const d = { ...js, inputs: [{ key: 'len', label: 'Length', type: 'int', default: 14 }] }
    const at = (hidden) => list([d], [{ instanceId: 'a', defId: 'u_js', inputs: {} }, { instanceId: 'b', defId: 'u_js', inputs: { len: 50 }, hidden }])
    expect(at(false)).toEqual(['RSI line (len 14)', 'RSI line (len 50)']); expect(at(true)).toEqual(at(false))
  })
})

// ⭐⭐ (2026-12-14, set d multi_part-D002/D006/D007/D008, strategy-D005, volatility_regime-D003) ONE INDICATOR IN TWO PANES
// IS ONE INDICATOR: the chart draws it as one instance per pane (`paneParts.expandPaneParts`: `a` and `a~price`), and the
// legend read the two parts as two copies, 'Laguerre RSI #1' in the pane and '#2' on price.
describe('the panes of one indicator are not two copies of it', () => {
  const list = (insts) => legendChips([], null, (id) => (String(id).startsWith('u_js') ? { ...def(), id, compute: { kind: 'script' } } : null), insts).map((c) => c.text)
  it('its own pane and its price part keep the one name', () => {
    expect(list([{ instanceId: 'a', defId: 'u_js', inputs: {} }, { instanceId: 'a~price', defId: 'u_js~price', inputs: {} }])).toEqual(['RSI line', 'RSI line'])
  })
  it('CONTROL: two copies, each in two panes, are still told apart, part by part', () => {
    expect(list([{ instanceId: 'a', defId: 'u_js', inputs: {} }, { instanceId: 'a~price', defId: 'u_js~price', inputs: {} },
      { instanceId: 'b', defId: 'u_js', inputs: {} }, { instanceId: 'b~price', defId: 'u_js~price', inputs: {} }]))
      .toEqual(['RSI line #1', 'RSI line #1', 'RSI line #2', 'RSI line #2'])
  })
})
