// (owner 2026-12-27) "Every time I open the app in Workspace it switches to Multi Chart by itself."
// The server's `multichart_state` is one shared copy, and any other window still showing the grid writes
// `mode: grid` back with its next save. This window opens on the view IT last switched to, and only a switch
// changes it: not the server's late answer, not another window's save.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'

const server = { prefs: {}, loading: false }
vi.mock('../../../hooks/usePreferences', () => ({
  default: () => ({ prefs: server.prefs, setPref: vi.fn(), loading: server.loading }),
}))

import useMultiChartState from './useMultiChartState'

const GRID = JSON.stringify({ mode: 'grid', layout: '2x2', cells: [], presentation: { desktop: { mode: 'grid' } } })
const WS = JSON.stringify({ mode: 'workspace', layout: '2x2', cells: [], presentation: { desktop: { mode: 'workspace' } } })

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); server.prefs = {}; server.loading = false })

describe('the board opens on the view this window last showed', () => {
  it('last switched to Workspace; the server (another window) says grid: stays on Workspace, before and after the answer', () => {
    const a = renderHook(() => useMultiChartState('desktop', 7))
    act(() => a.result.current.enterGrid('2x2'))
    act(() => a.result.current.exitGrid())
    a.unmount()

    server.prefs = {}; server.loading = true                       // a fresh open: the server has not answered yet
    const b = renderHook(() => useMultiChartState('desktop', 7))
    expect(b.result.current.state.mode).toBe('workspace')
    server.prefs = { multichart_state: GRID }; server.loading = false
    b.rerender()
    expect(b.result.current.state.mode).toBe('workspace')        // the late answer does not flip it
  })

  it('last switched to Multi Chart: opens on Multi Chart even while the server copy says workspace', () => {
    const a = renderHook(() => useMultiChartState('desktop', 7))
    act(() => a.result.current.enterGrid('2x2'))
    a.unmount()
    server.prefs = { multichart_state: WS }
    const b = renderHook(() => useMultiChartState('desktop', 7))
    expect(b.result.current.state.mode).toBe('grid')
  })

  it('a window that never switched follows the server copy', () => {
    server.prefs = { multichart_state: GRID }
    expect(renderHook(() => useMultiChartState('desktop', 7)).result.current.state.mode).toBe('grid')
  })

  it('it is per member: another account on this browser is not steered by it', () => {
    const a = renderHook(() => useMultiChartState('desktop', 7))
    act(() => a.result.current.enterGrid('2x2'))
    a.unmount()
    server.prefs = { multichart_state: WS }
    expect(renderHook(() => useMultiChartState('desktop', 8)).result.current.state.mode).toBe('workspace')
  })

  // (owner 2026-12-29) "sometimes it changes to Multi Chart by itself": the grid is mounted hidden behind the workspace,
  // and its page fill (or a group fill that lands late) wrote the view
  it('a fill of the grid while on Workspace fills the cells and never opens the grid, now or on the next open', async () => {
    server.prefs = { multichart_state: WS }
    const a = renderHook(() => useMultiChartState('desktop', 7))
    act(() => a.result.current.enterGrid('2x2'))
    act(() => a.result.current.exitGrid())
    act(() => a.result.current.startPaging({ kind: 'theme', id: 'x', name: 'X' }))
    await act(async () => { a.result.current.fillPage(['AAPL', 'MSFT'], { at: 0 }) })
    expect(a.result.current.state.cells.map(c => c.sym).filter(Boolean)).toEqual(['AAPL', 'MSFT'])
    expect(a.result.current.state.mode).toBe('workspace')
    await act(async () => { a.result.current.fillCells(['NVDA']) })
    await act(async () => { a.result.current.restoreCells([{ sym: 'SPY' }]) })
    expect(a.result.current.state.mode).toBe('workspace')
    a.unmount()
    sessionStorage.clear()
    expect(renderHook(() => useMultiChartState('desktop', 7)).result.current.state.mode).toBe('workspace')
  })

  it('a device that never switched is not flipped by the late answer, and keeps the view it opened on', () => {
    server.loading = true
    const a = renderHook(() => useMultiChartState('desktop', 7))
    expect(a.result.current.state.mode).toBe('workspace')
    server.prefs = { multichart_state: GRID }; server.loading = false
    a.rerender()
    expect(a.result.current.state.mode).toBe('workspace')
    a.unmount(); sessionStorage.clear()
    expect(renderHook(() => useMultiChartState('desktop', 7)).result.current.state.mode).toBe('workspace')
  })

  it('a member known only after the first render opens on THEIR view', () => {
    localStorage.setItem('uct.charts.lastMode.7.desktop', 'workspace')
    server.prefs = { multichart_state: GRID }
    const a = renderHook(({ id }) => useMultiChartState('desktop', id), { initialProps: { id: null } })
    a.rerender({ id: 7 })
    expect(a.result.current.state.mode).toBe('workspace')
  })

  it('a reload reopens what THIS tab showed, whatever another tab switched to since', () => {
    const a = renderHook(() => useMultiChartState('desktop', 7))
    act(() => a.result.current.exitGrid())
    a.unmount()
    localStorage.setItem('uct.charts.lastMode.7.desktop', 'grid')       // another tab
    expect(renderHook(() => useMultiChartState('desktop', 7)).result.current.state.mode).toBe('workspace')
  })

  it('a deliberate open still opens it: a saved grid, and the Agent\'s exact Undo puts the view back', async () => {
    server.prefs = { multichart_state: GRID }
    localStorage.setItem('uct.charts.lastMode.7.desktop', 'workspace')
    const a = renderHook(() => useMultiChartState('desktop', 7))
    const before = a.result.current.snapshot()
    await act(async () => { a.result.current.applyGridTemplate({ layout: { kind: 'multichart', layout: '2x2', cells: [] } }) })
    expect(a.result.current.state.mode).toBe('grid')
    await act(async () => { a.result.current.restoreSnapshot(before) })
    expect(a.result.current.state.mode).toBe('workspace')
  })
})
