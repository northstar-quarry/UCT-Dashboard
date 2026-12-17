// ⭐⭐ (2026-12-17, dev asks K004, K017, K006) an indicator in several panes puts its tables on the price chart
import { describe, it, expect } from 'vitest'
import { tablePaneBinding } from './objectTablePane.js'

const main = { id: 'price' }
const own = { id: 'own' }
const s = (pane, vis = true) => ({ series: { getPane: () => pane, options: () => ({ visible: vis }) } })

describe('the pane an indicator\'s tables stand in', () => {
  it('⭐⭐ THE CASE: declared equity first, averages on the price chart second: the price chart', () => {
    const mine = [s(own), s(main), s(main)]
    expect(tablePaneBinding(mine, main)).toBe(mine[1])
  })
  it('CONTROL: an indicator with one pane of its own stays in it', () => {
    const mine = [s(own), s(own)]
    expect(tablePaneBinding(mine, main)).toBe(mine[0])
  })
  it('a hidden line on the price chart does not pull the table there; with nothing shown, the first series', () => {
    const mine = [s(own), s(main, false)]
    expect(tablePaneBinding(mine, main)).toBe(mine[0])
    const none = [s(own, false), s(main, false)]
    expect(tablePaneBinding(none, main)).toBe(none[0])
    expect(tablePaneBinding([], main)).toBeUndefined()
  })
  it('a series that cannot say its pane or its options is read as shown, in no known pane', () => {
    const bare = [{ series: {} }, s(main)]
    expect(tablePaneBinding(bare, main)).toBe(bare[1])
    expect(tablePaneBinding([{ series: {} }], main)).toEqual({ series: {} })
  })
})
