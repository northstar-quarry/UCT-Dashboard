// AUDIT #3108 (b), the SHELL half: a panel's table DECLARES its columns up through the real plumbing (PanelTable's
// usePanelColumns → PanelViewContext.declare → TerminalShell's per-panel registry → useTerminalAgentHost → the Agent's
// page host), so terminal.setPanelView checks a sort or a column against the columns the panel really draws. A panel
// with no table declares nothing; a panel that goes away takes its declaration back.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { useEffect, useReducer } from 'react'
import { render, screen, act, cleanup } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import { AuthContext } from '../../context/AuthContext'
import { AgentContext } from '../../agent/agentApp'

const store = vi.hoisted(() => ({ prefs: {}, listeners: new Set(), writes: [] }))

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
  const { usePanelColumns } = await import('../../components/terminal/PanelTable')
  // MOST's own columns (MoversPanel: usePanelColumns, its sort kept in the view)
  const COLUMNS = [
    { key: 'sym', label: 'Symbol', required: true }, { key: 'last', label: 'Last ($)' }, { key: 'pct', label: '% Chg' },
    { key: 'volume', label: 'Volume' },
  ]
  function MoversStub() {
    const cols = usePanelColumns({ columns: COLUMNS, sortIn: 'view' })
    return <div data-testid="stub-Movers">{cols.visible.map((c) => c.key).join(',')}</div>
  }
  return {
    ...real,
    PANEL_IMPORTERS: {},
    panelComponent: (name) => (name === 'Movers' ? MoversStub : function Stub() { return <div data-testid={`stub-${name}`}>{name}</div> }),
  }
})

import TerminalShell from './TerminalShell'
import { saveTiming } from './useTerminalLayout'
import { TerminalRoute } from './TerminalRoutes'
import { DEFAULT_LAYOUT } from './boardModel'

const OPEN = { cohorts: ['terminal-next'], isPaid: true, optionsChainEnabled: true }
function setViewport(width) {
  window.matchMedia = (query) => {
    const max = /max-width:\s*(\d+)px/.exec(query)
    const min = /min-width:\s*(\d+)px/.exec(query)
    const matches = (!max || width <= Number(max[1])) && (!min || width >= Number(min[1]))
    return { matches, media: query, onchange: null, addListener() {}, removeListener() {},
      addEventListener() {}, removeEventListener() {}, dispatchEvent() { return false } }
  }
}
function seedBoard() {
  const panels = [
    { id: 'p1', code: 'MOST', channel: null, sym: null, args: [] },
    { id: 'p2', code: 'GP', channel: 'A', sym: null, args: [] },
  ]
  store.prefs = {
    terminal_layout: JSON.stringify({ ...DEFAULT_LAYOUT, count: 2, focus: 0, panels, closed: [] }),
    charts_workspace_groups: JSON.stringify({ A: 'NVDA' }),
  }
}
function renderShell(regs) {
  const app = { allowed: true, registerPage: (p) => { regs.push(p); return () => {} }, navigate: () => {} }
  return render(
    <AuthContext.Provider value={OPEN}>
      <AgentContext.Provider value={app}>
        <MemoryRouter initialEntries={['/terminal']}>
          <Routes>
            <Route path="/terminal" element={<TerminalRoute><TerminalShell /></TerminalRoute>} />
            <Route path="*" element={<div data-testid="elsewhere" />} />
          </Routes>
        </MemoryRouter>
      </AgentContext.Provider>
    </AuthContext.Provider>,
  )
}

beforeEach(() => {
  saveTiming.debounceMs = 0
  try { window.sessionStorage.clear() } catch { /* */ }
  try { window.localStorage.clear() } catch { /* */ }
  store.prefs = {}
  store.writes = []
  setViewport(1400)
})
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('the Agent\'s setPanelView reads the columns the panel on screen declares', () => {
  it('MOST declares its columns; a real key sorts, an unknown key and a panel with no table are refused, nothing written', async () => {
    seedBoard()
    const regs = []
    renderShell(regs)
    expect(await screen.findByTestId('stub-Movers')).toBeTruthy()
    const host = regs.at(-1)?.host
    expect(host?.terminalBoard).toBeTruthy()
    const snap = host.terminalBoard.snapshot()
    expect(snap.panels[0].columns.map((c) => c.key)).toEqual(['sym', 'last', 'pct', 'volume'])
    expect(snap.panels[1].columns).toBeUndefined()
    const writes = store.writes.length
    const bad = host.terminalBoard.planner.view(null, {}, { panel: 1, sort: 'change' })
    expect(bad.ok).toBe(false)
    expect(bad.error).toMatch(/“change” is not a column panel 1 \(MOST\) can sort by\. It sorts by: Symbol \(sym\), Last \(\$\) \(last\), % Chg \(pct\), Volume \(volume\)/)
    expect(host.terminalBoard.planner.view(null, {}, { panel: 2, sort: 'pct' }).error).toMatch(/Panel 2 \(GP\) shows no table/)
    const good = host.terminalBoard.planner.view(null, {}, { panel: 1, sort: '% chg', hide: ['volume'] })
    expect(good.ok).toBe(true)
    expect(good.layout.panels[0].view).toEqual({ sort: { key: 'pct', dir: 'desc' }, cols: { hidden: ['volume'] } })
    expect(store.writes.length).toBe(writes)              // planning writes nothing
    await act(async () => { expect(host.terminalBoard.apply(good.serial, {})).toBe(true) })
    expect(JSON.parse(store.prefs.terminal_layout).panels[0].view).toEqual({ sort: { key: 'pct', dir: 'desc' }, cols: { hidden: ['volume'] } })
  })
})
