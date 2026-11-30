/* ⭐ (2026-11-29, REPEAT-VISIT INSTANT OPEN, step 1) THE BOARD'S FIRST FRAME FROM THE DEVICE'S COPY (lib/boardSnapshot.js).
 *
 * The preferences hook is a stand-in that behaves as the real one does with the record armed: while nothing is cached it
 * serves `provisionalBoardPrefs()` and says `provisional` (hooks/usePreferences.boardSnapshot.test.jsx pins the real one).
 *   BS1 ⛔ the wrong member never renders: A's record, the page holds B: no commit ever shows A's board, the record is gone
 *   BS2 (control) the member's own record IS the first frame, before the preferences answer
 *   BS3 ⛔ nothing is written from it: a drag, a linked ticker and every timer while provisional write nothing
 *   BS4 same rev + same board: adopted IN PLACE: no switch mark, the geometry never changes, nothing remounts
 *   BS5 a different rev (same board): ONE switch; a different board: ONE switch, straight to the server's board (no
 *       empty board between)
 *   BS6 after the server board settles, the record is rewritten with the new rev
 *   BS7 the server holds no board: the device's copy does not stand
 */
import { render, act, cleanup, screen } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import { vi, describe, test, expect, beforeEach, afterEach } from 'vitest'
import { MemoryRouter } from 'react-router-dom'

const mounts = { n: 0 }
vi.mock('./WidgetHost', async () => {
  const { useEffect } = await import('react')
  const { useWorkspace } = await import('./WorkspaceContext')
  function StubWidget({ widget }) {
    const { setGroupSym } = useWorkspace()
    useEffect(() => { mounts.n += 1 }, [])
    return (
      <div data-testid={`body-${widget.id}`}>
        <button data-testid={`pick-${widget.id}`} onClick={() => setGroupSym(widget.color, 'NVDA')}>pick</button>
      </div>
    )
  }
  return { default: StubWidget }
})
vi.mock('./mobile/MobileChartsApp', () => ({ default: () => <div data-testid="mobile-charts-app">MOBILE</div> }))
vi.mock('./grid/MultiChartGrid', () => ({ default: () => <div data-testid="multichart-grid">GRID</div> }))
vi.mock('./grid/MultiChartMenu', () => ({ default: () => <div data-testid="multichart-menu">MC MENU</div> }))
const gridCommits = []
vi.mock('react-grid-layout', async () => {
  const { useLayoutEffect, useRef } = await import('react')
  return {
    Responsive: ({ children, onLayoutChange, className, layouts }) => {
      const ref = useRef(null)
      const lg = (layouts && layouts.lg) || []
      useLayoutEffect(() => { gridCommits.push({ classes: String(ref.current?.className || ''), geo: JSON.stringify(lg.map(({ i, x, y, w, h }) => ({ i, x, y, w, h }))) }) })
      return (
        <div ref={ref} data-testid="rgl-responsive" className={`react-grid-layout ${className || ''}`}>
          <button data-testid="rgl-drag" onClick={() => onLayoutChange && onLayoutChange([{ i: 'w1', x: 2, y: 2, w: 6, h: 8 }])}>drag</button>
          {children}
        </div>
      )
    },
    WidthProvider: (C) => C,
  }
})
vi.mock('../journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))

// the preferences hook: `undefined` = nothing cached (the read in flight); the record stands in meanwhile
const prefStore = (() => {
  let data
  const subs = new Set()
  return {
    get: () => data,
    set: (p) => { data = p; subs.forEach((f) => f()) },
    reset: () => { data = undefined },
    subscribe: (f) => { subs.add(f); return () => subs.delete(f) },
  }
})()
const setPref = vi.fn(() => Promise.resolve(true))
const setPrefMerged = vi.fn(() => Promise.resolve(true))
vi.mock('../../hooks/usePreferences', async () => {
  const { provisionalBoardPrefs } = await import('../../lib/boardSnapshot')
  return {
    default: function usePreferences() {
      const data = useSyncExternalStore(prefStore.subscribe, prefStore.get)
      const prov = data === undefined ? provisionalBoardPrefs() : null
      return { prefs: { theme: 'oled', ...(prov || {}), ...(data || {}) }, setPref, setPrefMerged, loading: data === undefined, readFailed: false, provisional: !!prov }
    },
    parsePref: (raw, fallback) => {
      if (raw == null) return fallback
      if (typeof raw !== 'string') return raw
      try { return JSON.parse(raw) } catch { return fallback }
    },
    refreshPreferences: vi.fn(),
    whenWritesSettle: () => Promise.resolve(),
  }
})
vi.mock('../../hooks/useMediaQuery', () => ({ default: () => false }))
vi.mock('../../context/AuthContext', async () => {
  const { createContext } = await import('react')
  const value = { user: { id: 'A', role: 'user', plan: 'pro' }, addressSpaceEnabled: false }
  return { AuthContext: createContext(value), useAuth: () => value }
})
vi.mock('../../hooks/useChartLayouts', () => ({
  default: () => ({ global: [], mine: [], isLoading: false, saveLayout: async () => ({}), deleteLayout: async () => {}, refresh: () => {} }),
}))

import ChartsWorkspace from './ChartsWorkspace'
import { BOARD_SNAPSHOT_KEY, BOARD_SNAPSHOT_FLAG_KEY, __resetBoardSnapshotForTests } from '../../lib/boardSnapshot'
import { publishPrefsUser, __resetPrefsSessionForTests } from '../../lib/prefsSession'
import { __setWorkspaceDocStampForTests } from '../../lib/workspaceDoc'

const board = (w = 12, id = 'w1') => JSON.stringify({ widgets: [{ id, type: 'scanner', color: 'A', x: 0, y: 0, w, h: 10, opts: {} }], cols: 24, version: 1 })
const A_BOARD = board(12)
const GROUPS = JSON.stringify({ A: 'AMD', B: null, C: null, D: null })
function seedRecord(user = 'A', { rev = '5|', layout = A_BOARD, groups = GROUPS } = {}) {
  localStorage.setItem(BOARD_SNAPSHOT_KEY, JSON.stringify({ v: 1, userId: user, rev, at: Date.now(), prefs: { charts_workspace_layout: layout, charts_workspace_groups: groups } }))
}
const writes = () => [...setPref.mock.calls, ...setPrefMerged.mock.calls]
const marks = () => gridCommits.filter((c) => c.classes.includes('charts-switching')).length
const geos = () => [...new Set(gridCommits.map((c) => c.geo))]
const renderWS = () => render(<MemoryRouter><ChartsWorkspace /></MemoryRouter>)
// the server's answer lands: its read said `document; v=<v>`
const land = (p, v = 5) => act(() => { __setWorkspaceDocStampForTests(v == null ? null : `document; v=${v}`); prefStore.set(p) })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  gridCommits.length = 0
  mounts.n = 0
  setPref.mockClear(); setPrefMerged.mockClear()
  localStorage.clear()
  __resetBoardSnapshotForTests(); __resetPrefsSessionForTests()
  __setWorkspaceDocStampForTests(null)
  prefStore.reset()
  localStorage.setItem(BOARD_SNAPSHOT_FLAG_KEY, '1')
  localStorage.setItem('uct.signedIn.v1', '1')
  window.history.replaceState({}, '', '/charts')
  globalThis.fetch = vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) }))
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  delete globalThis.fetch
  __resetBoardSnapshotForTests(); __resetPrefsSessionForTests()
  window.history.replaceState({}, '', '/')
})

describe('the board\'s first frame from the device\'s copy', () => {
  test('BS1 the wrong member never renders, and the record is gone', () => {
    seedRecord('A')
    publishPrefsUser('B')
    renderWS()
    expect(screen.queryByTestId('body-w1')).toBeNull()
    expect(gridCommits.every((c) => !c.geo.includes('"w1"'))).toBe(true)
    expect(localStorage.getItem(BOARD_SNAPSHOT_KEY)).toBeNull()
  })

  test('BS2 control: the member\'s own record is the first frame, before the answer', () => {
    seedRecord('A')
    publishPrefsUser('A')
    renderWS()
    expect(screen.getByTestId('body-w1')).toBeInTheDocument()
    expect(gridCommits[0].geo).toContain('"w1"')
  })

  test('BS3 nothing is written from it: a drag, a linked ticker, every timer', () => {
    seedRecord('A')
    publishPrefsUser('A')
    renderWS()
    act(() => { screen.getByTestId('rgl-drag').click() })
    act(() => { screen.getByTestId('pick-w1').click() })
    act(() => { vi.advanceTimersByTime(10_000) })
    expect(writes()).toEqual([])
  })

  test('BS4 same rev, same board: adopted in place (no switch, no geometry change, no remount)', async () => {
    seedRecord('A', { rev: '5|' })
    publishPrefsUser('A')
    renderWS()
    const first = gridCommits.length
    land({ charts_workspace_layout: A_BOARD, charts_workspace_groups: GROUPS }, 5)
    act(() => { vi.advanceTimersByTime(600) })
    expect(gridCommits.length).toBeGreaterThanOrEqual(first)
    expect(marks()).toBe(0)
    expect(geos()).toHaveLength(1)
    expect(mounts.n).toBe(1)
  })

  test('BS5a a different rev (the same board): one switch', () => {
    seedRecord('A', { rev: '4|' })
    publishPrefsUser('A')
    renderWS()
    land({ charts_workspace_layout: A_BOARD, charts_workspace_groups: GROUPS }, 5)
    act(() => { vi.advanceTimersByTime(600) })
    expect(marks()).toBe(1)
  })

  test('BS5b a different board: one switch, straight to the server\'s board', () => {
    seedRecord('A', { rev: '5|' })
    publishPrefsUser('A')
    renderWS()
    land({ charts_workspace_layout: board(18), charts_workspace_groups: GROUPS }, 5)
    act(() => { vi.advanceTimersByTime(600) })
    expect(marks()).toBe(1)
    const g = geos()
    expect(g).toHaveLength(2)
    expect(g[0]).toContain('"w":12')
    expect(g[1]).toContain('"w":18')
  })

  test('BS6 once settled on the server\'s board, the record is rewritten with its rev', async () => {
    seedRecord('A', { rev: '4|' })
    publishPrefsUser('A')
    renderWS()
    land({ charts_workspace_layout: board(18), charts_workspace_groups: GROUPS }, 9)
    await act(async () => { vi.advanceTimersByTime(3000) })
    await act(async () => { await Promise.resolve() })
    const r = JSON.parse(localStorage.getItem(BOARD_SNAPSHOT_KEY))
    expect(r.rev).toBe('9|')
    expect(r.prefs.charts_workspace_layout).toBe(board(18))
  })

  test('BS7 the server holds no board: the device\'s copy does not stand', () => {
    seedRecord('A')
    publishPrefsUser('A')
    renderWS()
    land({ chart_settings: '{}' }, 5)
    act(() => { vi.advanceTimersByTime(600) })
    expect(screen.queryByTestId('body-w1')).toBeNull()
  })
})
