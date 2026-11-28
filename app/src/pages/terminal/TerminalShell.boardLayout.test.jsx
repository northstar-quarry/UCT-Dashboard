// Gap audit C7 in the shell: six and eight panels, the arrangement picker, and the resize dividers
// (pointer + keyboard). A drag must not re-render or remount a panel while it moves; it saves once,
// on release. A phone keeps one panel at a time with no dividers.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { useEffect, useReducer } from 'react'
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import { AuthContext } from '../../context/AuthContext'

const store = vi.hoisted(() => ({ prefs: {}, listeners: new Set(), writes: [], renders: 0, mounts: 0 }))

vi.mock('../../hooks/usePreferences', () => {
  const parsePref = (raw, fallback) => {
    if (raw == null) return fallback
    if (typeof raw !== 'string') return raw
    try { return JSON.parse(raw) } catch { return fallback }
  }
  const notify = () => store.listeners.forEach((f) => f())
  return {
    parsePref,
    default: function usePreferences() {
      const [, force] = useReducer((x) => x + 1, 0)
      useEffect(() => { store.listeners.add(force); return () => store.listeners.delete(force) }, [])
      return {
        prefs: store.prefs,
        loading: false,
        setPref: (k, v) => { store.writes.push([k, v]); store.prefs = { ...store.prefs, [k]: v }; notify() },
        setPrefMerged: async (k, updater) => {
          const next = updater(parsePref(store.prefs[k], undefined))
          if (next === undefined) return
          const v = typeof next === 'string' ? next : JSON.stringify(next)
          store.writes.push([k, v]); store.prefs = { ...store.prefs, [k]: v }; notify()
        },
      }
    },
  }
})

vi.mock('./panels', async (importOriginal) => {
  const real = await importOriginal()
  const stubs = new Map()
  return {
    ...real,
    PANEL_IMPORTERS: {},
    panelComponent: (name) => {
      if (!stubs.has(name)) {
        stubs.set(name, function Stub({ sym }) {
          store.renders += 1
          useEffect(() => { store.mounts += 1 }, [])
          return <div data-testid={`stub-${name}`}>{name}:{sym || '-'}</div>
        })
      }
      return stubs.get(name)
    },
  }
})

import TerminalShell from './TerminalShell'
import { saveTiming } from './useTerminalLayout'
import { TerminalRoute } from './TerminalRoutes'
import { DEFAULT_LAYOUT } from './boardModel'
import { expectNoAxeViolations } from '../journal-2-0/a11y/axeHarness'

function setViewport(width) {
  window.matchMedia = (query) => {
    const max = /max-width:\s*(\d+)px/.exec(query)
    const min = /min-width:\s*(\d+)px/.exec(query)
    const matches = (!max || width <= Number(max[1])) && (!min || width >= Number(min[1]))
    return { matches, media: query, onchange: null, addListener() {}, removeListener() {},
      addEventListener() {}, removeEventListener() {}, dispatchEvent() { return false } }
  }
}

const OPEN = { cohorts: ['terminal-next'], isPaid: true, optionsChainEnabled: true }

function seedBoard(over = {}) {
  const panels = [
    { id: 'p1', code: 'GP', channel: 'A', sym: null, args: [] },
    { id: 'p2', code: 'FA', channel: 'A', sym: null, args: [] },
    { id: 'p3', code: 'CN', channel: 'B', sym: null, args: [] },
    { id: 'p4', code: 'DES', channel: 'A', sym: null, args: [] },
  ]
  store.prefs = {
    terminal_layout: JSON.stringify({ ...DEFAULT_LAYOUT, count: 2, focus: 0, panels, closed: [], ...over }),
    charts_workspace_groups: JSON.stringify({ A: 'NVDA', B: 'SPY' }),
  }
}

function renderShell() {
  return render(
    <AuthContext.Provider value={OPEN}>
      <MemoryRouter initialEntries={['/terminal']}>
        <Routes>
          <Route path="/terminal" element={<TerminalRoute><TerminalShell /></TerminalRoute>} />
        </Routes>
      </MemoryRouter>
    </AuthContext.Provider>,
  )
}

const grid = () => screen.getByTestId('terminal-grid')
const saved = () => JSON.parse(store.prefs.terminal_layout)
const shownPanels = () => screen.queryAllByTestId(/^terminal-panel-\d$/).length
const click = async (id) => { await act(async () => { fireEvent.click(screen.getByTestId(id)) }) }
const sizeGrid = () => {
  grid().getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 600, right: 1000, bottom: 600, x: 0, y: 0 })
}

beforeEach(() => {
  saveTiming.debounceMs = 0
  try { window.sessionStorage.clear() } catch { /* */ }
  try { window.localStorage.clear() } catch { /* */ }
  store.prefs = {}
  store.writes = []
  store.renders = 0
  store.mounts = 0
  setViewport(1400)
})
afterEach(() => cleanup())

describe('six and eight panels', () => {
  it('the bar offers 1 2 3 4 6 8; 6 shows six panels and stores count 4 + shown 6 for older code', async () => {
    seedBoard()
    renderShell()
    for (const n of [1, 2, 3, 4, 6, 8]) expect(screen.getByTestId(`terminal-count-${n}`)).toBeTruthy()
    expect(screen.queryByTestId('terminal-count-5')).toBeNull()
    await click('terminal-count-6')
    expect(shownPanels()).toBe(6)
    expect(saved()).toMatchObject({ count: 4, shown: 6 })
    expect(grid().getAttribute('data-arr')).toBe('6a')
    expect(screen.getByTestId('terminal-count-6').getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByTestId('terminal-count-6').getAttribute('aria-keyshortcuts')).toBeNull()
    await click('terminal-count-8')
    expect(shownPanels()).toBe(8)
    expect(screen.getAllByRole('separator')).toHaveLength(4)
  })

  it('a stored six-panel board opens with six', () => {
    seedBoard({ count: 4, shown: 6 })
    renderShell()
    expect(shownPanels()).toBe(6)
  })
})

describe('the arrangement picker', () => {
  it('lists this count\'s arrangements, the default first, and a pick is saved for that count', async () => {
    seedBoard({ count: 4 })
    renderShell()
    const sel = screen.getByTestId('terminal-arrangement')
    expect(sel.value).toBe('4a')
    expect([...sel.options].map((o) => o.textContent)).toEqual(['Two by two', 'One big, three stacked', 'Four columns'])
    await act(async () => { fireEvent.change(sel, { target: { value: '4b' } }) })
    expect(grid().getAttribute('data-arr')).toBe('4b')
    expect(saved().arr).toEqual({ 4: '4b' })
    expect(grid().style.getPropertyValue('--bl-areas')).toBe('"a b" "a c" "a d"')
    expect(store.mounts).toBe(4)                                   // re-arranged, nothing remounted
  })

  it('one panel has no picker and no divider', () => {
    seedBoard({ count: 1 })
    renderShell()
    expect(screen.queryByTestId('terminal-arrangement')).toBeNull()
    expect(screen.queryAllByRole('separator')).toHaveLength(0)
  })
})

describe('the dividers', () => {
  it('a pointer drag moves the split live without re-rendering a panel, then saves once on release', async () => {
    seedBoard()
    renderShell()
    sizeGrid()
    const d = screen.getByTestId('terminal-divider-col-1-0')
    expect(d.getAttribute('aria-valuenow')).toBe('50')
    const renders = store.renders
    const mounts = store.mounts
    const writes = store.writes.length
    fireEvent.pointerDown(d, { pointerId: 1, button: 0, clientX: 500, clientY: 100 })
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 580, clientY: 100 })
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 600, clientY: 100 })
    expect(grid().style.getPropertyValue('--bl-cols')).toBe('60fr 40fr')
    expect(d.getAttribute('aria-valuenow')).toBe('60')
    expect(store.renders).toBe(renders)                            // no panel rendered during the drag
    expect(store.writes.length).toBe(writes)                       // nothing saved yet
    await act(async () => { fireEvent.pointerUp(window, { pointerId: 1, clientX: 600, clientY: 100 }) })
    expect(saved().sizes).toEqual({ '2a': { c: [60, 40] } })
    expect(store.mounts).toBe(mounts)                              // nothing remounted
    expect(store.writes.filter(([k]) => k === 'terminal_layout').length).toBe(1)
  })

  it('a drag stops at the 15% / 85% bounds', async () => {
    seedBoard()
    renderShell()
    sizeGrid()
    const d = screen.getByTestId('terminal-divider-col-1-0')
    fireEvent.pointerDown(d, { pointerId: 1, button: 0, clientX: 500, clientY: 100 })
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 990, clientY: 100 })
    await act(async () => { fireEvent.pointerUp(window, { pointerId: 1, clientX: 990, clientY: 100 }) })
    expect(saved().sizes['2a'].c).toEqual([85, 15])
  })

  it('a cancelled drag puts the split back and saves nothing', async () => {
    seedBoard()
    renderShell()
    sizeGrid()
    const writes = store.writes.length
    const d = screen.getByTestId('terminal-divider-col-1-0')
    fireEvent.pointerDown(d, { pointerId: 1, button: 0, clientX: 500, clientY: 100 })
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 700, clientY: 100 })
    await act(async () => { fireEvent.pointerCancel(window, { pointerId: 1 }) })
    expect(grid().style.getPropertyValue('--bl-cols')).toBe('1fr 1fr')
    expect(store.writes.length).toBe(writes)
  })

  it('arrow keys move a focused divider, Home and a double-click make it even again', async () => {
    seedBoard()
    renderShell()
    const d = () => screen.getByTestId('terminal-divider-col-1-0')
    await act(async () => { fireEvent.keyDown(d(), { key: 'ArrowRight' }) })
    expect(saved().sizes).toEqual({ '2a': { c: [52, 48] } })
    expect(d().getAttribute('aria-valuenow')).toBe('52')
    await act(async () => { fireEvent.keyDown(d(), { key: 'ArrowLeft', shiftKey: true }) })
    expect(saved().sizes).toEqual({ '2a': { c: [42, 58] } })
    await act(async () => { fireEvent.keyDown(d(), { key: 'ArrowUp' }) })       // not this divider's axis
    expect(saved().sizes).toEqual({ '2a': { c: [42, 58] } })
    await act(async () => { fireEvent.keyDown(d(), { key: 'Home' }) })
    expect(saved().sizes).toBeUndefined()
    await act(async () => { fireEvent.keyDown(d(), { key: 'End' }) })
    await act(async () => { fireEvent.keyDown(d(), { key: 'ArrowLeft' }) })
    expect(saved().sizes).toEqual({ '2a': { c: [48, 52] } })
    await act(async () => { fireEvent.doubleClick(d()) })
    expect(saved().sizes).toBeUndefined()
    expect(grid().style.getPropertyValue('--bl-cols')).toBe('1fr 1fr')
  })

  it('a row divider takes Up / Down, and the sizes come back on the next visit', async () => {
    seedBoard({ count: 4 })
    const { unmount } = renderShell()
    const row = screen.getByTestId('terminal-divider-row-1-0')
    expect(row.getAttribute('aria-orientation')).toBe('horizontal')
    await act(async () => { fireEvent.keyDown(row, { key: 'ArrowDown', shiftKey: true }) })
    expect(saved().sizes).toEqual({ '4a': { r: [60, 40] } })
    unmount()
    renderShell()
    expect(grid().style.getPropertyValue('--bl-rows')).toBe('60fr 40fr')
    expect(screen.getByTestId('terminal-divider-row-1-0').getAttribute('aria-valuenow')).toBe('60')
  })

  it('the board with its dividers passes axe', async () => {
    seedBoard({ count: 4 })
    const { container } = renderShell()
    expect(screen.getAllByRole('separator')).toHaveLength(2)
    await expectNoAxeViolations(container)
  })

  it('a maximised panel hides the dividers and the arrangement (one panel fills the grid)', async () => {
    seedBoard({ count: 4 })
    renderShell()
    await act(async () => { fireEvent.keyDown(window, { code: 'KeyM', key: 'm', altKey: true }) })
    expect(grid().getAttribute('data-maximised')).toBe('true')
    expect(grid().getAttribute('data-arr')).toBeNull()
    expect(screen.queryAllByRole('separator')).toHaveLength(0)
  })
})

describe('a phone keeps today\'s behaviour', () => {
  it('one panel at a time, no dividers, no arrangement, the 1-4 count buttons', () => {
    setViewport(400)
    seedBoard({ count: 4, sizes: { '4a': { c: [70, 30] } } })
    renderShell()
    expect(grid().getAttribute('data-count')).toBe('1')
    expect(grid().getAttribute('data-arr')).toBeNull()
    expect(grid().getAttribute('style')).toBeNull()
    expect(screen.queryAllByRole('separator')).toHaveLength(0)
    expect(screen.queryByTestId('terminal-arrangement')).toBeNull()
    expect(screen.getAllByTestId(/^terminal-phone-count-/).map((b) => b.textContent)).toEqual(['1', '2', '3', '4'])
  })

  it('a board set to six on a desktop shows its count on the phone bar, pressed, and six tabs', () => {
    setViewport(400)
    seedBoard({ count: 4, shown: 6 })
    renderShell()
    expect(screen.getAllByTestId(/^terminal-phone-count-/).map((b) => b.textContent)).toEqual(['1', '2', '3', '4', '6'])
    expect(screen.getByTestId('terminal-phone-count-6').getAttribute('aria-pressed')).toBe('true')
    expect(screen.getAllByTestId(/^terminal-phone-switch-/)).toHaveLength(6)
  })
})

describe('the boards-in-tabs shell (TERMINAL_BOARD_TABS_ENABLED)', () => {
  it('Edit board offers 6 and 8 and the arrangement, and the dividers work there too', async () => {
    seedBoard({ count: 4 })
    render(
      <AuthContext.Provider value={{ ...OPEN, terminalBoardTabsEnabled: true }}>
        <MemoryRouter initialEntries={['/terminal']}>
          <Routes>
            <Route path="/terminal" element={<TerminalRoute><TerminalShell /></TerminalRoute>} />
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>,
    )
    await click('terminal-edit-board')
    const bar = screen.getByTestId('terminal-edit-bar')
    expect(bar.querySelector('[data-testid="terminal-count-8"]')).toBeTruthy()
    const sel = screen.getByTestId('terminal-arrangement')
    await act(async () => { fireEvent.change(sel, { target: { value: '4c' } }) })
    expect(grid().getAttribute('data-arr')).toBe('4c')
    expect(saved().arr).toEqual({ 4: '4c' })
    expect(screen.getAllByRole('separator')).toHaveLength(3)
    await click('terminal-count-6')
    expect(shownPanels()).toBe(6)
  })
})
