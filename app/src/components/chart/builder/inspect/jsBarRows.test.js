import { describe, it, expect } from 'vitest'
import { jsBarRows } from './jsBarRows'

describe('jsBarRows', () => {
  const meta = { outputs: { mid: { type: 'line', label: 'Mid' }, lvl: { type: 'hline', price: 70 }, sig: { type: 'marker' } } }
  const columns = { mid: Float64Array.from([1, NaN, 3]), sig: Float64Array.from([0, 1, 0]) }
  it('every declared output on the bar, a level for an hline, null where there is no value', () => {
    expect(jsBarRows(meta, columns, 1)).toEqual([
      { key: 'mid', label: 'Mid', kind: 'line', value: null },
      { key: 'lvl', label: 'lvl', kind: 'hline', level: 70, value: null },
      { key: 'sig', label: 'sig', kind: 'marker', value: 1 },
    ])
    expect(jsBarRows(meta, columns, 2)[0].value).toBe(3)
  })
  it('CONTROL: no outputs, no rows; a bar out of range reads null', () => {
    expect(jsBarRows({ outputs: {} }, {}, 0)).toEqual([])
    expect(jsBarRows(null, null, 0)).toEqual([])
    expect(jsBarRows(meta, columns, 9)[0].value).toBeNull()
  })
})
