/**
 * Widget settings comes after the board (2026-12-28; chartsFirstLoad.lazy.test.js has the import graph): its code is not part of the page's
 * first load, and the press that opens it does not show that.
 *   W1 the board opens without it; it is fetched in idle time once the page has settled
 *   W2 a press after that shows the window in the press itself
 *   W3 a press before that: its button reads as held down in the press, the board stays up, nothing else is drawn, and the window opens when
 *      the code lands
 *   W4 the phone shell has no such window and never fetches it
 *   W5 a widget's own gear, before that: the same, and the widget's panel is never drawn without the window it belongs in (it used to open
 *      beside the widget and jump); of two presses the last one's page opens
 *   W6 offline: it says so, the board stays, the page is not reloaded, and the next press online opens it
 *   W7 online with the file gone (a deploy): it says so, and the page is not reloaded
 *   W8 the member goes to another page before the code lands, this board kept behind it: no window opens over that page, then or on the way
 *      back; the next press opens it
 * Mutation proof: useIdleWhen's line removed -> W1, W2 red; its wait dropped -> W1 red; the page set before the code is here -> W5 red; the button not
 * marked -> W3, W5 red; not unmarked -> W3 red; the failure swallowed -> W6, W7 red; one sentence for both -> W6 red; `!isMobile` dropped -> W4 red;
 * the window opened wherever the member is -> W8 red; as it was at ee5b3cd7cd (React's lazy, lazyWithRetry) -> W3, W5, W6, W7 red.
 */
import { Suspense, useContext } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const st = vi.hoisted(() => ({ asked: 0, phone: false, prefs: {}, fails: false, arrive: null }))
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

// A widget as far as its gear goes: the real hooks (density/widgetDock.js), and the panel they open. (Made again for each page load: its contexts are.)
const widgetsAre = () => vi.doMock('./WidgetHost', async () => {
  const { useDockedSettingsState, WidgetIdContext } = await import('./density/widgetDock')
  const Body = ({ type }) => {
    const [open, setOpen] = useDockedSettingsState(), id = useContext(WidgetIdContext)
    return <div data-testid={`body-${type}`}><button type="button" data-testid={`gear-${id}`} onClick={() => setOpen(o => !o)}><i data-testid={`icon-${id}`} /></button>{open && <div data-testid="widget-panel">{id}</div>}</div>
  }
  return { default: ({ widget }) => <WidgetIdContext.Provider value={widget.id}><Body type={widget.type} /></WidgetIdContext.Provider> }
})
const codeIs = () => vi.doMock('./density/WidgetSettingsWindow', async () => {
  st.asked += 1
  await st.arrive
  if (st.fails) throw new TypeError('Failed to fetch dynamically imported module')
  return { default: ({ page, onClose }) => <div role="dialog" data-testid="widget-settings-window" data-page={page}><button type="button" onClick={onClose}>close</button></div> }
})
const wait = ms => act(() => new Promise(r => setTimeout(r, ms)))
let ChartsWorkspace, timers
beforeEach(async () => {
  vi.resetModules()
  st.asked = 0; st.phone = false; st.fails = false; st.arrive = null
  st.prefs = { charts_workspace_layout: JSON.stringify({ widgets: [{ id: 'w0', type: 'news', color: 'A', x: 0, y: 0, w: 6, h: 4, opts: {} }, { id: 'w1', type: 'alerts', color: 'A', x: 6, y: 0, w: 6, h: 4, opts: {} }], cols: 24 }) }
  localStorage.clear(); sessionStorage.clear()
  codeIs(); widgetsAre()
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
const page = props => <MemoryRouter><Suspense fallback={<div data-testid="page-gone" />}><ChartsWorkspace {...props} /></Suspense></MemoryRouter>
const open = async props => { const r = render(page(props)); await wait(50); return r }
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

  const button = () => screen.getByTestId('open-widget-settings')
  const held = el => [el.getAttribute('aria-busy'), el.hasAttribute('data-opening')]
  const codeLater = () => { let go; st.arrive = new Promise(r => { go = r }); return go }
  test('W3 a press that comes first is held down until the window opens', async () => {
    const land = codeLater()
    await open()
    press()
    expect(held(button()), 'in the press itself').toEqual(['true', true])
    await wait(60)
    expect(screen.queryByTestId('page-gone'), 'the board left the screen while the window loaded').toBeNull()
    expect(screen.getByTestId('body-news')).toBeTruthy()
    expect(screen.queryByTestId('widget-settings-window')).toBeNull()
    land()
    expect((await screen.findByTestId('widget-settings-window')).dataset.page).toBe('looks')
    await wait(10)
    expect(held(button())).toEqual([null, false])
    fireEvent.click(screen.getByText('close'))
    press() // CONTROL: its code is here now
    expect(screen.getByTestId('widget-settings-window')).toBeTruthy()
  })

  test("W5 from a widget's own gear too, and its panel only ever with the window", async () => {
    const land = codeLater()
    await open()
    const alone = [], seen = new MutationObserver(() => { if (screen.queryByTestId('widget-panel') && !screen.queryByTestId('widget-settings-window')) alone.push(screen.getByTestId('widget-panel').textContent) })
    seen.observe(document.body, { childList: true, subtree: true })
    fireEvent.click(screen.getByTestId('icon-w0')) // (the press is on what is in the button)
    expect(held(screen.getByTestId('gear-w0'))).toEqual(['true', true])
    fireEvent.click(screen.getByTestId('gear-w1'))
    await wait(60)
    expect(screen.queryByTestId('widget-panel')).toBeNull()
    land()
    expect((await screen.findByTestId('widget-settings-window')).dataset.page, 'the last press').toBe('w:w1')
    expect(screen.getByTestId('widget-panel').textContent).toBe('w1')
    await wait(10)
    seen.disconnect()
    expect(alone, 'a panel with no window to be in').toEqual([])
    expect([held(screen.getByTestId('gear-w0')), held(screen.getByTestId('gear-w1'))]).toEqual([[null, false], [null, false]])
  })

  const online = v => Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => v })
  const failed = async () => {
    st.fails = true
    await open()
    sessionStorage.clear()
    press()
    const said = await screen.findByTestId('workspace-notice')
    expect(screen.getByTestId('body-news'), 'the board').toBeTruthy()
    expect(screen.queryByTestId('page-gone')).toBeNull()
    expect(sessionStorage.getItem('uct.chunk-reload-attempted'), 'the mark a reload leaves (utils/lazyWithRetry.js)').toBeNull()
    await wait(10)
    expect(held(button())).toEqual([null, false])
    return said.textContent
  }
  test('W6 offline it says so, reloads nothing, and opens on the next press online', async () => {
    online(false)
    try {
      expect(await failed()).toMatch(/You are offline/)
      online(true); st.fails = false; codeIs()
      press()
      expect(await screen.findByTestId('widget-settings-window')).toBeTruthy()
    } finally { delete navigator.onLine }
  })
  test('W8 the member on another page by then: no window over it, and the next press on the board opens it', async () => {
    const land = codeLater()
    const { rerender } = await open({ routeLayer: true })
    press()
    rerender(page({ routeLayer: true, routeHidden: true }))
    land()
    await wait(60)
    expect(st.asked, 'NON-VACUITY: the code landed').toBe(1)
    expect(screen.queryByTestId('widget-settings-window'), 'over the page the member went to').toBeNull()
    rerender(page({ routeLayer: true }))
    await wait(60)
    expect(screen.queryByTestId('widget-settings-window'), 'back on the board').toBeNull()
    expect(held(button())).toEqual([null, false])
    press()
    expect(screen.getByTestId('widget-settings-window').dataset.page).toBe('looks')
  })
  test('W7 online with the file gone it says so and reloads nothing', async () => {
    expect(await failed()).toMatch(/could not load.*reload the page when it suits you/)
  })

  test('W4 never on the phone shell, which has none', async () => {
    st.phone = true
    await open()
    expect(screen.getByTestId('phone-shell')).toBeTruthy()
    await settle()
    expect(st.asked).toBe(0)
  })
})
