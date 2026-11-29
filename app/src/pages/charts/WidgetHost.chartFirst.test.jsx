// The board's non-chart widgets wait for the first chart frame on their queued placeholder (useChartFirstFrame).
// INVARIANTS: (1) FIXED GEOMETRY: the widget's frame (its outer element's class and inline style, its header) is the same
// while it waits and once its body mounts: only the body's content changes, so react-grid-layout's geometry and the chart
// pane's rect never move; (2) NO WRONG DATA: the waiting body is the neutral placeholder, never a widget's content;
// (3) the board wires the gate for non-chart widgets only.
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { WorkspaceContext } from './WorkspaceContext'

vi.mock('./widgets/WatchlistWidget', () => ({ default: () => <div data-testid="body-watchlist">WATCHLIST ROWS</div> }))
const { default: WidgetHost } = await import('./WidgetHost')
const ws = { groupSyms: { A: 'SPY', B: null, C: null, D: null }, setGroupSym: () => {} }
const frameOf = (container) => {
  const outer = container.firstElementChild
  const header = outer.querySelector('.charts-widget-drag-handle')
  return { cls: outer.className, style: outer.getAttribute('style'), header: header ? header.outerHTML : null }
}

describe('a waiting widget keeps its final frame', () => {
  it('(1)(2) the same frame while waiting and once mounted; the placeholder shows no widget content', () => {
    const w = { id: 'wl', type: 'watchlist', color: 'A', opts: {} }
    const el = (mounted) => <WorkspaceContext.Provider value={ws}><WidgetHost widget={w} mounted={mounted} onRemove={() => {}} onColorChange={() => {}} /></WorkspaceContext.Provider>
    const { container, rerender } = render(el(false))
    const waiting = frameOf(container)
    expect(screen.queryByTestId('body-watchlist')).toBe(null)
    expect(screen.getByText('Loading…')).toBeTruthy()
    rerender(el(true))
    expect(screen.getByTestId('body-watchlist')).toBeTruthy()
    expect(frameOf(container)).toEqual(waiting)
  })
  it('(3) the board gates non-chart widgets only, on the main board\'s mount queue', () => {
    const src = fs.readFileSync(path.resolve(__dirname, './ChartsWorkspace.jsx'), 'utf8')
    expect(src).toContain("mounted={h.onPopOut ? mainBoardMountedIds.has(w.id) && ((boardRestMayMount && boardRestAdmitted.has(w.id)) || resolveActiveTab(w).type === 'chart') : true}")
    expect(src).toContain('const boardRestAdmitted = useStagedRest(mainBoardRestIds, boardRestMayMount)')
    expect(src).toContain('const boardRestMayMount = useChartFirstFrame(mainBoardTypes)')
  })
})
