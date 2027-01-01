// app/src/pages/charts/storedAsShown.test.js — would the stored board come back as it is on the screen? (lib/quietReload.js)
//   W1 the workspace: the same, in any spacing, order and form   W2 another ticker, layout or template: no; another grid behind it: yes
//   G1 the grid: the same, whatever view is stored and whatever its cells are called; one that was never stored too
//   G2 another chart, timeframe, size or list in it: no; another workspace behind it: yes
import { describe, it, expect } from 'vitest'
import { storedAsShown } from './storedAsShown'
import { readGrid } from './grid/useMultiChartState'

const layout = { widgets: [{ id: 'c1', type: 'chart', color: 'A' }] }
const grid = { mode: 'grid', layout: '1x2', cells: [{ id: 'g1', sym: 'NVDA', tf: '5' }, { id: 'g2', sym: 'QQQ', tf: 'D' }] }
const stored = {
  charts_workspace_layout: JSON.stringify(layout), charts_active_template: 'tpl_1', charts_workspace_groups: '{"A":"NVDA","B":"QQQ","C":null,"D":null}',
  multichart_state: JSON.stringify(grid),
}
const saved = (k) => stored[k]
const workspace = { grid: null, tickers: { A: 'NVDA', B: 'QQQ', C: null, D: null }, saved }
const open = (raw) => ({ grid: { ...readGrid(raw), mode: 'grid' }, tickers: {}, saved: () => 'something else' })

describe('the workspace is open', () => {
  const comesBack = (other, board = workspace) => storedAsShown({ ...stored, ...other }, board)
  it('W1 the same, in any spacing, order and form', () => {
    for (const same of [
      {}, { charts_workspace_layout: JSON.stringify(layout, null, 2) }, { charts_workspace_layout: layout },
      { charts_workspace_groups: '{"B":"QQQ","A":"NVDA"}' }, { charts_workspace_groups: { A: 'NVDA', B: 'QQQ' } },
    ]) expect(comesBack(same), JSON.stringify(same)).toBe(true)
    const fresh = { grid: null, tickers: { A: null, B: null, C: null, D: null }, saved: () => undefined }
    expect(storedAsShown({}, fresh)).toBe(true)                            // nothing was ever stored
    expect(storedAsShown(stored, fresh)).toBe(false)
  })
  it('W2 another ticker, layout or template: no. Another grid behind it: yes', () => {
    for (const other of [
      { charts_workspace_groups: '{"A":"AMD","B":"QQQ"}' }, { charts_workspace_groups: '{"A":"NVDA"}' }, { charts_workspace_groups: '{"A":"QQQ","B":"NVDA"}' }, { charts_workspace_groups: undefined },
      { charts_workspace_layout: '{"widgets":[]}' }, { charts_workspace_layout: undefined }, { charts_active_template: 'tpl_2' },
    ]) expect(comesBack(other), JSON.stringify(other)).toBe(false)
    expect(comesBack({ multichart_state: '{"mode":"grid","layout":"1x1","cells":[{"sym":"TSLA","tf":"5"}]}' })).toBe(true)
    // what this window saved last is no measure for the tickers: a popup elsewhere saved AMD, and the board shows NVDA
    const popup = { ...stored, charts_workspace_groups: '{"A":"AMD","B":"QQQ"}' }
    expect(storedAsShown(popup, { ...workspace, saved: (k) => popup[k] })).toBe(false)
  })
})

describe('the grid is open', () => {
  const comesBack = (now, board = open(stored.multichart_state)) => storedAsShown({ ...stored, multichart_state: now && JSON.stringify(now) }, board)
  it('G1 the same, whatever view is stored and whatever its cells are called; one that was never stored too', () => {
    expect(comesBack(grid)).toBe(true)
    expect(comesBack({ ...grid, mode: 'workspace', presentation: { mobile: { mode: 'grid' } } })).toBe(true)      // another window went back to the workspace
    expect(comesBack({ ...grid, cells: grid.cells.map((c, i) => ({ ...c, id: `other${i}` })) })).toBe(true)
    expect(comesBack(undefined, open(undefined))).toBe(true)
  })
  it('G2 another chart, timeframe, size or list in it: no. Another workspace behind it: yes', () => {
    const [a, b] = grid.cells
    for (const other of [
      { ...grid, cells: [{ ...a, sym: 'TSLA' }, b] }, { ...grid, cells: [{ ...a, tf: '15' }, b] }, { ...grid, cells: [b, a] }, { ...grid, layout: '2x1' },
      { ...grid, cells: [{ ...a, chartType: 'line' }, b] }, { ...grid, syncCrosshair: true }, undefined,
    ]) expect(comesBack(other), JSON.stringify(other)).toBe(false)
    expect(comesBack(grid, open(undefined))).toBe(false)
    expect(storedAsShown({ multichart_state: stored.multichart_state }, open(stored.multichart_state))).toBe(true)
  })
})
