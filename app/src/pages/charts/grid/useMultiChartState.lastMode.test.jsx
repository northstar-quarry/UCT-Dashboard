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

beforeEach(() => { localStorage.clear(); server.prefs = {}; server.loading = false })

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
})
