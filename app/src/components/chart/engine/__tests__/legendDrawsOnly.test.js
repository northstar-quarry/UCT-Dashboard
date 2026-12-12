// (2026-12-12, lane V) An indicator that draws only a table, labels or markers has one plain name row, never a struck one.
import { describe, it, expect } from 'vitest'
import { legendChips } from '../readout.js'

const plot = (key, extra = {}) => ({ key, label: key, style: 'line', hidden: true, legend: { decimals: 2 }, ...extra })
const formula = (plots, objects = { programVersion: 1 }) => ({ id: 'f', meta: { name: 'Stats', shortName: 'Stats' }, compute: { kind: 'ast' }, inputs: [], plots, objects })
const script = (plots) => ({ id: 'f', meta: { name: 'Counts', shortName: 'Counts' }, compute: { kind: 'script' }, inputs: [], plots })
const rows = (def, inst = {}) => legendChips([], null, () => def, [{ instanceId: 'i', defId: 'f', inputs: {}, ...inst }])
  .map((c) => [c.label, c.hidden, c.computed, c.value])

describe('an indicator that draws no line', () => {
  it('a formula table: one row, its name, not shown as hidden and not as "no value"', () => {
    expect(rows(formula([plot('a'), plot('b')]))).toEqual([[expect.any(String), false, undefined, null]])
  })
  it('hidden by the member, it says hidden', () => {
    expect(rows(formula([plot('a')]), { hidden: true })[0][1]).toBe(true)
    expect(rows(script([]), { hidden: true })[0][1]).toBe(true)
  })
  it('one line that is drawn keeps the other as hidden, as before', () => {
    expect(rows(formula([plot('a'), plot('b', { hidden: false })])).map((r) => r[1])).toEqual([true, false])
  })
  it('hidden lines with nothing drawn beside them stay hidden', () => {
    expect(rows(formula([plot('a')], null))[0][1]).toBe(true)
  })
  it('a JavaScript table or marker indicator has a row with its name', () => {
    expect(rows(script([]))).toEqual([['Counts', false, undefined, null]])
    expect(rows(script([{ key: 'm', label: 'Hit', style: 'markers' }]))).toEqual([['Counts', false, undefined, null]])
  })
})
