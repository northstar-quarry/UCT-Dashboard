/**
 * Widget settings comes after the board (2026-12-28; chartsFirstLoad.lazy.test.js has the import graph): its code is not part of the page's
 * first load, and the press that opens it does not show that.
 *   W1 the board opens without it; it is fetched in idle time once the page has settled
 *   W2 a press after that shows the window in the press itself
 *   W3 a press before that still opens it, on the page the press was for
 *   W4 the phone shell has no such window and never fetches it
 * Mutation proof: useIdleWhen's line removed -> W1, W2 red; its wait dropped -> W1 red; the `<Suspense>` around the window removed -> W3 red;
 * `!isMobile` dropped -> W4 red.
 */
import { Suspense } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const st = vi.hoisted(() => ({ asked: 0, phone: false, prefs: {} }))
vi.mock('./WidgetHost', () => ({ default: ({ widget }) => <div data-testid={`body-${widget.type}`} /> }))
vi.mock('./mobile/MobileChartsApp', () => ({ default: () => <div data-testid="phone-shell" /> }))
vi.mock('./grid/MultiChartGrid', () => ({ default: () => null }))
vi.mock('./grid/MultiChartMenu', () => ({ default: () => null }))
vi.mock('react-grid-layout', () => ({ Responsive: ({ children }) => <div>{children}</div>, WidthProvider: C => C }))
vi.mock('../../hooks/usePreferences', () => ({
  default: () => ({ prefs: st.prefs, setPref: () => {}, loading: false }),
  parsePref: (raw, fallback) => { if (raw == null) return fallback; if (typeof raw !== 'string') return raw; try { return JSON.parse(raw) } catch { return fallback } },
}))
vi.mock('../../hooks/useMediaQuery', () => ({ default: () => st.phone }))
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 1, role: 'user' } }) }))
vi.mock('../../hooks/useChartLayouts', () => ({ default: () => ({ global: [], mine: [], isLoading: false, saveLayout: async () => ({}), deleteLayout: async () => {}, refresh: () => {} }) }))

const wait = ms => act(() => new Promise(r => setTimeout(r, ms)))
let ChartsWorkspace, timers
beforeEach(async () => {
  vi.resetModules()
  st.asked = 0; st.phone = false
  st.prefs = { charts_workspace_layout: JSON.stringify({ widgets: [{ id: 'w0', type: 'news', color: 'A', x: 0, y: 0, w: 6, h: 4, opts: {} }], cols: 24 }) }
  localStorage.clear(); sessionStorage.clear()
  vi.doMock('./density/WidgetSettingsWindow', () => { st.asked += 1; return { default: ({ page, onClose }) => <div role="dialog" data-testid="widget-settings-window" data-page={page}><button type="button" onClick={onClose}>close</button></div> } })
  ;({ default: ChartsWorkspace } = await import('./ChartsWorkspace'))
  // The page's own 4 s, handed over when a test says so: every other timer runs.
  timers = []
  const plain = globalThis.setTimeout
  vi.spyOn(globalThis, 'setTimeout').mockImplementation((fn, ms, ...a) => { if (ms === 4000) { timers.push(fn); return 0 } return plain(fn, ms, ...a) })
  window.requestIdleCallback = cb => plain(() => cb({ timeRemaining: () => 50, didTimeout: false }), 0)
  window.cancelIdleCallback = clearTimeout
}, 120_000)
afterEach(() => { cleanup(); vi.restoreAllMocks(); delete window.requestIdleCallback; delete window.cancelIdleCallback })

// (the app draws every page inside a boundary of its own: what suspends without one nearer takes the whole page off the screen)
const open = async () => { render(<MemoryRouter><Suspense fallback={<div data-testid="page-gone" />}><ChartsWorkspace /></Suspense></MemoryRouter>); await wait(50) }
const settle = async () => { for (const fn of timers.splice(0)) act(() => fn()); await wait(50) }
const press = () => fireEvent.click(screen.getByTestId('open-widget-settings'))

describe('Widget settings on the Charts page', () => {
  test('W1 is fetched once the page has settled, not while it opens', async () => {
    await open()
    expect(screen.getByTestId('body-news'), 'NON-VACUITY: the board is up').toBeTruthy()
    expect(st.asked).toBe(0)
    await settle()
    expect(st.asked).toBe(1)
    expect(screen.queryByTestId('widget-settings-window')).toBeNull()
  })

  test('W2 and then a press shows it at once', async () => {
    await open()
    await settle()
    press()
    expect(screen.getByTestId('widget-settings-window').dataset.page).toBe('looks')
    fireEvent.click(screen.getByText('close'))
    expect(screen.queryByTestId('widget-settings-window')).toBeNull()
  })

  test('W3 a press that comes first opens it too, and the board stays up', async () => {
    await open()
    press()
    expect(screen.queryByTestId('page-gone'), 'the board left the screen while the window loaded').toBeNull()
    expect((await screen.findByTestId('widget-settings-window')).dataset.page).toBe('looks')
    expect(screen.getByTestId('body-news')).toBeTruthy()
  })

  test('W4 never on the phone shell, which has none', async () => {
    st.phone = true
    await open()
    expect(screen.getByTestId('phone-shell')).toBeTruthy()
    await settle()
    expect(st.asked).toBe(0)
  })
})
