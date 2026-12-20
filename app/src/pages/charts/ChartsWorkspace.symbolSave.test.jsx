// A scan is saved once, where it stops (groupSymSavePace.js).
//
// Measured on production 2026-11-14: a 40-chart scan at 0.7 s a chart made 38 saves of the linked
// ticker (POST /api/auth/preferences), each 0.17 s of server work when calm and 0.7 to 2.1 s after a
// restart, for symbols the member had already left. A pick on its own is saved 0.4 s later, as
// before; changes less than GROUP_SCAN_GAP_MS apart are a scan and are saved once, GROUP_SCAN_SAVE_MS
// after the last one. Leaving the board or the page going away saves a pending symbol at once.
//
// Same mock shape as ChartsWorkspace.memberSwitch.test.jsx; the stub widget links any ticker.
import { render, screen, act } from '@testing-library/react'
import { vi, describe, test, expect, beforeEach, afterEach } from 'vitest'
import { MemoryRouter } from 'react-router-dom'

const SYMS = ['AAA', 'BBB', 'CCC', 'DDD', 'EEE']
vi.mock('./WidgetHost', async () => {
  const { useWorkspace } = await import('./WorkspaceContext')
  function StubWidget({ widget }) {
    const { setGroupSym } = useWorkspace()
    return (
      <div data-testid={`body-${widget.type}`}>
        {['AAA', 'BBB', 'CCC', 'DDD', 'EEE'].map((s) => (
          <button key={s} data-testid={`pick-${s}`} onClick={() => setGroupSym(widget.color, s)}>{s}</button>
        ))}
      </div>
    )
  }
  return { default: StubWidget }
})
vi.mock('./mobile/MobileChartsApp', () => ({ default: () => <div>MOBILE</div> }))
vi.mock('./grid/MultiChartGrid', () => ({ default: () => <div>GRID</div> }))
vi.mock('./grid/MultiChartMenu', () => ({ default: () => <div>MC MENU</div> }))
vi.mock('react-grid-layout', () => ({
  Responsive: ({ children }) => <div data-testid="rgl-responsive">{children}</div>,
  WidthProvider: (C) => C,
}))

const setPref = vi.fn()
let mockPrefs = {}
vi.mock('../../hooks/usePreferences', () => ({
  default: () => ({ prefs: mockPrefs, setPref, setPrefMerged: vi.fn(), loading: false }),
  parsePref: (raw, fallback) => {
    if (raw == null) return fallback
    if (typeof raw !== 'string') return raw
    try { return JSON.parse(raw) } catch { return fallback }
  },
  refreshPreferences: vi.fn(),
  whenWritesSettle: () => Promise.resolve(),
}))
vi.mock('../../hooks/useMediaQuery', () => ({ default: () => false }))
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 1, role: 'user' } }) }))
let mockMine = []
vi.mock('../../hooks/useChartLayouts', () => ({
  default: () => ({ global: [], mine: mockMine, isLoading: false, saveLayout: async () => ({}), deleteLayout: async () => {}, refresh: () => {} }),
}))

import ChartsWorkspace from './ChartsWorkspace'
import { publishPrefsUser, __resetPrefsSessionForTests } from '../../lib/prefsSession'
import { GROUP_SAVE_MS, GROUP_SCAN_GAP_MS, GROUP_SCAN_SAVE_MS, SAVE_INPUT_QUIET_MS, SAVE_INPUT_HOLD_MAX_MS, armQuietSave } from './groupSymSavePace'

const BOARD = JSON.stringify({ widgets: [{ id: 'a1', type: 'scanner', color: 'C', x: 0, y: 0, w: 24, h: 20, opts: {} }], cols: 24, version: 1 })
const saved = () => setPref.mock.calls.filter(([k]) => k === 'charts_workspace_groups').map(([, v]) => JSON.parse(v).C)
const pick = (s) => act(() => { screen.getByTestId(`pick-${s}`).click() })
const pass = (ms) => act(() => { vi.advanceTimersByTime(ms) })
function renderWS() {
  window.history.replaceState({}, '', '/charts')
  return render(<MemoryRouter><ChartsWorkspace /></MemoryRouter>)
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  setPref.mockReset()
  localStorage.clear()
  __resetPrefsSessionForTests()
  publishPrefsUser('A')
  mockPrefs = { charts_workspace_layout: BOARD }
  mockMine = []
  globalThis.fetch = vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) }))
})
afterEach(() => {
  vi.useRealTimers()
  delete globalThis.fetch
  __resetPrefsSessionForTests()
  window.history.replaceState({}, '', '/')
})

describe('saving the linked ticker', () => {
  test('a pick is saved GROUP_SAVE_MS later, as before', () => {
    renderWS()
    pick('AAA')
    pass(GROUP_SAVE_MS - 1)
    expect(saved()).toEqual([])
    pass(1)
    expect(saved()).toEqual(['AAA'])
    pass(10_000)
    expect(saved()).toEqual(['AAA'])                                   // once
  })

  test('a scan of five charts is two saves: its first chart, and the one it stopped on', () => {
    renderWS()
    const STEP = 700
    expect(STEP).toBeLessThan(GROUP_SCAN_GAP_MS)
    expect(STEP).toBeGreaterThan(GROUP_SAVE_MS)                        // (the old rule saved every one of these)
    for (const s of SYMS) { pick(s); pass(STEP) }
    expect(saved()).toEqual(['AAA'])                                   // nothing for BBB, CCC, DDD while it runs
    pass(GROUP_SCAN_SAVE_MS - STEP - 1)
    expect(saved()).toEqual(['AAA'])
    pass(1)
    expect(saved()).toEqual(['AAA', 'EEE'])
    pass(10_000)
    expect(saved()).toEqual(['AAA', 'EEE'])
  })

  test('CONTROL: picks further apart than the gap are each saved GROUP_SAVE_MS after', () => {
    renderWS()
    pick('AAA')
    pass(GROUP_SCAN_GAP_MS + 1)
    expect(saved()).toEqual(['AAA'])
    pick('BBB')
    pass(GROUP_SAVE_MS - 1)
    expect(saved()).toEqual(['AAA'])
    pass(1)
    expect(saved()).toEqual(['AAA', 'BBB'])
  })

  test('the same symbol announced twice for one move is one pick, not a scan', () => {
    renderWS()
    pick('AAA')
    pick('AAA')                                                        // a list and its chart both report it
    pass(GROUP_SAVE_MS)
    expect(saved()).toEqual(['AAA'])
  })

  test('after a scan has rested, the next pick is a pick again', () => {
    renderWS()
    pick('AAA'); pass(700); pick('BBB')
    pass(GROUP_SCAN_SAVE_MS)
    expect(saved()).toEqual(['AAA', 'BBB'])
    pass(GROUP_SCAN_GAP_MS)
    pick('CCC')
    pass(GROUP_SAVE_MS)
    expect(saved()).toEqual(['AAA', 'BBB', 'CCC'])
  })

  test('leaving the board mid-scan saves the symbol left, once', () => {
    const { unmount } = renderWS()
    pick('AAA'); pass(700); pick('BBB'); pass(100)
    expect(saved()).toEqual(['AAA'])
    unmount()
    expect(saved()).toEqual(['AAA', 'BBB'])
    pass(10_000)
    expect(saved()).toEqual(['AAA', 'BBB'])
  })

  test('the page going away mid-scan saves the symbol left, once', () => {
    renderWS()
    pick('AAA'); pass(700); pick('BBB'); pass(100)
    expect(saved()).toEqual(['AAA'])
    act(() => { window.dispatchEvent(new Event('pagehide')) })
    expect(saved()).toEqual(['AAA', 'BBB'])
    pass(10_000)
    expect(saved()).toEqual(['AAA', 'BBB'])
    act(() => { window.dispatchEvent(new Event('pagehide')) })          // nothing pending: nothing written
    expect(saved()).toEqual(['AAA', 'BBB'])
  })

  // Lane M1 (2026-12-20): the iOS app / mobile Safari report an app switch with `visibilitychange`, often with no
  // `pagehide` ever after (the process is killed in the background). The pick must leave the device at the switch.
  test('the page going HIDDEN (app switch on a phone) saves the pick still waiting, once', () => {
    renderWS()
    pick('CCC')
    pass(100)
    expect(saved()).toEqual([])
    const vs = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState')
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    try {
      act(() => { document.dispatchEvent(new Event('visibilitychange')) })
      expect(saved()).toEqual(['CCC'])
      pass(10_000)
      expect(saved()).toEqual(['CCC'])
    } finally {
      delete document.visibilityState
      if (vs) Object.defineProperty(Document.prototype, 'visibilityState', vs)
    }
  })

  test('CONTROL: the page becoming VISIBLE does not cut a pick\'s wait short', () => {
    renderWS()
    pick('CCC')
    pass(100)
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })   // jsdom: visible
    expect(saved()).toEqual([])
    pass(GROUP_SAVE_MS)
    expect(saved()).toEqual(['CCC'])
  })

  test('a scan pending when another member signs in is dropped, never written into their account', () => {
    renderWS()
    pick('AAA'); pass(700); pick('BBB')
    act(() => { publishPrefsUser('B') })
    pass(10_000)
    expect(saved()).toEqual(['AAA'])
  })

  test('once the board is gone its listener is gone too', () => {
    const add = vi.spyOn(window, 'addEventListener')
    const remove = vi.spyOn(window, 'removeEventListener')
    try {
      const { unmount } = renderWS()
      const added = add.mock.calls.filter(([type]) => type === 'pagehide').map(([, fn]) => fn)
      expect(added.length).toBeGreaterThan(0)
      unmount()
      const removed = remove.mock.calls.filter(([type]) => type === 'pagehide').map(([, fn]) => fn)
      for (const fn of added) expect(removed).toContain(fn)
    } finally {
      add.mockRestore(); remove.mockRestore()
    }
  })
})

// ⛔ (2026-12-02, key-task census: the save's timer started a 227 ms task inside a press) a save never starts within
// SAVE_INPUT_QUIET_MS of an input (groupSymSavePace.js armQuietSave). The whole clock is faked here (the press clock
// reads Date.now).
describe('a board save never starts inside a press', () => {
  const press = (type = 'keydown') => act(() => { window.dispatchEvent(new Event(type)) })
  // (each test an hour after the last: the press clock is the page's, and a press of an earlier test must be old)
  let hour = 0
  beforeEach(() => { vi.useRealTimers(); vi.useFakeTimers(); vi.setSystemTime(Date.UTC(2026, 11, 2, 15, 0) + (++hour) * 3_600_000) })

  test('Q1 (red first) a key 100 ms before the save is due: the save waits until the key is SAVE_INPUT_QUIET_MS old', () => {
    renderWS()
    pick('AAA')
    pass(GROUP_SAVE_MS - 100)
    press()
    pass(100)
    expect(saved(), 'saved 100 ms after a key').toEqual([])
    pass(SAVE_INPUT_QUIET_MS - 100 - 1)
    expect(saved()).toEqual([])
    pass(1)
    expect(saved()).toEqual(['AAA'])
  })

  test('Q2 (red first) the wheel and a typed character count as a key does', () => {
    for (const type of ['wheel', 'input', 'pointerdown']) {
      setPref.mockReset()
      const { unmount } = renderWS()
      pass(5000)
      pick('BBB')
      pass(GROUP_SAVE_MS - 50)
      press(type)
      pass(50)
      expect(saved(), type).toEqual([])
      pass(SAVE_INPUT_QUIET_MS)
      expect(saved(), type).toEqual(['BBB'])
      unmount()
      setPref.mockReset()
    }
  })

  test('Q3 CONTROL: no input near it: saved GROUP_SAVE_MS after the pick, to the millisecond', () => {
    renderWS()
    press()
    pass(SAVE_INPUT_QUIET_MS)
    pick('AAA')
    pass(GROUP_SAVE_MS - 1)
    expect(saved()).toEqual([])
    pass(1)
    expect(saved()).toEqual(['AAA'])
  })

  test('Q4 (red first) leaving the page while the save is held by inputs saves it at once, once', () => {
    renderWS()
    pick('AAA')
    pass(GROUP_SAVE_MS - 10)
    press()
    pass(50)                                     // past its time, held
    expect(saved()).toEqual([])
    act(() => { window.dispatchEvent(new Event('pagehide')) })
    expect(saved()).toEqual(['AAA'])
    pass(10_000)
    expect(saved()).toEqual(['AAA'])
  })

  test('Q5 the helper: held while inputs keep coming, SAVE_INPUT_HOLD_MAX_MS at most; the armed timer is always in the ref', () => {
    const ref = { current: null }
    let last = -Infinity
    const fn = vi.fn()
    armQuietSave(ref, fn, 400, () => last)
    const first = ref.current
    for (let t = 0; t < 400 + SAVE_INPUT_HOLD_MAX_MS - 200; t += 100) { vi.advanceTimersByTime(100); last = Date.now() }
    expect(fn, 'NON-VACUITY: still held').not.toHaveBeenCalled()
    expect(ref.current, 'a re-armed timer the flush paths cannot clear').not.toBe(first)
    for (let t = 0; t < 600; t += 100) { vi.advanceTimersByTime(100); last = Date.now() }
    expect(fn, 'held for as long as the member presses').toHaveBeenCalledTimes(1)
    // ...and clearing the ref's timer cancels a held save
    const fn2 = vi.fn()
    armQuietSave(ref, fn2, 400, () => Date.now() - 10)   // a press 10 ms before whenever it looks
    vi.advanceTimersByTime(450)
    expect(fn2, 'NON-VACUITY: held').not.toHaveBeenCalled()
    clearTimeout(ref.current)
    vi.advanceTimersByTime(10_000)
    expect(fn2).not.toHaveBeenCalled()
  })

  // ── review of #3717: the hold made an old race wide (a save of the board that was left, landing after the new board's)
  const guide = (name) => document.querySelector(`[data-guide="${name}"]`)
  const click = (el) => { expect(el, 'the control is offered').toBeTruthy(); act(() => { el.click() }) }
  const groupWrites = () => setPref.mock.calls.filter(([k]) => k === 'charts_workspace_groups').map(([, v]) => JSON.parse(v).C)
  const pickThenHold = () => {
    renderWS()
    pick('AAA')
    pass(GROUP_SAVE_MS - 10)
    press('pointerdown')                         // the click that opens the menu: an input, and it holds the save
    pass(50)
    expect(saved(), 'NON-VACUITY: the ticker save is held').toEqual([])
    click(guide('workspace.layoutsMenuBtn'))
  }

  test('Q8 (red first) New layout while the ticker save is held: the tickers of the board that was left are never written after the new board has written its own', () => {
    pickThenHold()
    press('pointerdown')
    click(guide('workspace.newLayout'))
    pass(4000)
    expect(groupWrites(), 'NON-VACUITY: the new board wrote its (empty) tickers').toContain(null)
    expect(groupWrites().at(-1), 'the ticker of the board that was left landed over the new one').toBe(null)
    expect(groupWrites().slice(groupWrites().indexOf(null))).toEqual([null])
  })

  test('Q9 CONTROL: opening a layout keeps the tickers on screen, so the held save is still theirs and still lands', async () => {
    mockMine = [{ id: 7, name: 'Second board', scope: 'user', layout: JSON.parse(BOARD) }]
    pickThenHold()
    click(guide('workspace.openLayout'))
    press('pointerdown')
    click([...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Second board'))
    pass(4000)
    expect(groupWrites(), 'a switch that keeps the tickers lost the last one').toContain('AAA')
  })

  test('Q10 (red first) Save layout while the ticker save is held writes the tickers once, not again when the hold ends', () => {
    pickThenHold()
    click(guide('workspace.saveLayout'))
    press('pointerdown')
    click(guide('workspace.saveCurrent'))
    expect(groupWrites()).toEqual(['AAA'])
    pass(4000)
    expect(groupWrites()).toEqual(['AAA'])
  })

  test('Q11 a newer pick supersedes a held save: one write, the newer ticker', () => {
    renderWS()
    pick('AAA')
    pass(GROUP_SAVE_MS - 10)
    press()
    pass(50)
    expect(saved(), 'NON-VACUITY: held').toEqual([])
    pick('BBB')                                  // while the first is still held
    pass(4000)
    expect(saved()).toEqual(['BBB'])
  })

  test('Q12 (red first) the bound is exact: a save under constant input starts SAVE_INPUT_HOLD_MAX_MS after its time, not later', () => {
    const fn = vi.fn()
    armQuietSave({ current: null }, fn, 400, () => Date.now() - 10)
    vi.advanceTimersByTime(400 + SAVE_INPUT_HOLD_MAX_MS - 1)
    expect(fn, 'NON-VACUITY: held to the bound').not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(fn).toHaveBeenCalledTimes(1)
  })

  test('Q6 (red first) the input clock is read when the save is ARMED (the press clock starts on its first read)', () => {
    const lastInput = vi.fn(() => -Infinity)
    armQuietSave({ current: null }, () => {}, 400, lastInput)
    expect(lastInput).toHaveBeenCalledTimes(1)
  })

  test('Q7 an input stamped in the future (a clock set back) holds nothing', () => {
    const fn = vi.fn()
    armQuietSave({ current: null }, fn, 400, () => Date.now() + 60_000)
    vi.advanceTimersByTime(400)
    expect(fn).toHaveBeenCalledTimes(1)
  })
})
