// The charts a board shows, for the double buffer's budget (boardCharts.js; review of #4747, L3).
import { describe, it, expect } from 'vitest'
import { boardChartCount } from './boardCharts'

const chart = (id, extra = {}) => ({ id, type: 'chart', ...extra })
describe('boardChartCount', () => {
  it('a chart widget once, its extra chart tabs not counted', () => {
    expect(boardChartCount([chart('a'), chart('b', { opts: { chartTabs: [{ id: 't1' }, { id: 't2' }] } })])).toBe(2)
  })
  it('a chart in a widget tab counts only while that tab is the one shown', () => {
    const tabbed = (active) => ({ id: 'w', type: 'watchlist', wtabs: [{ id: 'x', type: 'chart' }], activeWtab: active })
    expect(boardChartCount([chart('a'), tabbed(0)])).toBe(1)
    expect(boardChartCount([chart('a'), tabbed(1)])).toBe(2)
    const chartWithNews = (active) => ({ id: 'c', type: 'chart', wtabs: [{ id: 'n', type: 'news' }], activeWtab: active })
    expect(boardChartCount([chartWithNews(0)])).toBe(1)
    expect(boardChartCount([chartWithNews(1)]), 'its news tab is shown: no chart on screen').toBe(0)
  })
  it('nothing for no widgets, non-chart widgets, junk', () => {
    expect(boardChartCount(null)).toBe(0)
    expect(boardChartCount([{ id: 'w', type: 'watchlist' }, null, { type: 'chart' }])).toBe(0)
  })
})
