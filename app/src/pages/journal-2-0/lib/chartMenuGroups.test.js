import { describe, it, expect } from 'vitest'
import { chartGroups } from './chartMenuGroups'

const row = (id, label = id, more = {}) => ({ id, label, onSelect: () => id, ...more })
const chart = () => [
  { id: 'priceactions', title: 'At $196.13', items: [row('pa-line'), row('pa-copy')] },
  { id: 'region', title: 'Chart', items: [row('pr-ind', 'Indicators', { kind: 'submenu', submenu: [] }), row('pr-log', 'Log scale', { kind: 'toggle' }), row('pr-vol', 'Hide volume')] },
  { id: 'tf', title: 'Timeframe', items: [row('tf-60', '1 hour', { kind: 'toggle', checked: false }), row('tf-D', 'Daily', { kind: 'toggle', checked: true })] },
  { id: 'ctype', title: 'Chart type', items: [row('ct-candles', 'Candles', { kind: 'toggle', checked: true }), row('ct-line', 'Line', { kind: 'toggle', checked: false })] },
]

describe('chartGroups', () => {
  it('the timeframes, the chart types and the chart\'s own switches are one row each, under "Chart"', () => {
    const [price, group, ...more] = chartGroups(chart())
    expect(more).toEqual([])
    expect(price.items.map((i) => i.id)).toEqual(['pa-line', 'pa-copy'])
    expect(group.title).toBe('Chart')
    expect(group.items.map((i) => i.label)).toEqual(['Timeframe', 'Chart type', 'Indicators', 'Chart options'])
    expect(group.items.map((i) => i.value)).toEqual(['Daily', 'Candles', undefined, undefined])
    expect(group.items.at(-1).submenu.map((i) => i.id)).toEqual(['pr-log', 'pr-vol'])
  })
  it('one of a list is on: its rows are choices, and each keeps its id, its mark and what it does', () => {
    const tf = chartGroups(chart())[1].items[0]
    expect(tf.submenu.map((i) => [i.id, i.kind, i.checked, i.onSelect()])).toEqual([['tf-60', 'choice', false, 'tf-60'], ['tf-D', 'choice', true, 'tf-D']])
  })
  it('no row of the chart is lost', () => {
    const ids = (sections) => sections.flatMap((s) => s.items).flatMap((i) => (i.submenu?.length ? i.submenu.map((x) => x.id) : [i.id])).sort()
    expect(ids(chartGroups(chart()))).toEqual(ids(chart()))
  })
  it('a pane, an indicator or the price scale sends no such lists: its rows stay as they are', () => {
    const volume = [{ id: 'region', title: 'Volume', items: [row('pr-vol'), row('vol-ma')] }]
    expect(chartGroups(volume)).toBe(volume)
    expect(chartGroups([])).toEqual([])
  })
  it('lists without a "Chart" group still get one', () => {
    const only = chart().filter((s) => s.id === 'tf')
    expect(chartGroups(only).map((s) => [s.id, s.title, s.items.length])).toEqual([['region', 'Chart', 1]])
  })
})
