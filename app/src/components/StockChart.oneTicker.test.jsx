// WHAT A CHART REMEMBERS OF ONE TICKER IS NEVER SENT FOR THE NEXT (2026-12-29). The real chart on the real library (a stubbed
// canvas), stepped by a list beside it; what is checked is what would be SENT, or drawn on whom. All prices are synthetic: AAA
// runs about 91 to 109, BBB about 459 to 541.
//   N1  Alt+N on AAA (CONTROL), then on to BBB with the mouse at rest (an arrow key, a click on a row): no alert, the hint is shown
//   N2  the mouse moved on BBB: BBB's own price
//   N3  a second chart, where the mouse went after: Alt+N on the first one has no price (a widget's two layers, a popup on a board)
//   C1  "Clear all drawings" of a host's menu opened on AAA: BBB's and AAA's drawings both stay
//   R1  the app-root menu (popup, dark pool, Terminal, Research, Review, Journal, Screener): CONTROL "Draw line at $..." draws on AAA
//   R2  ...and it closes with the ticker it was opened on: nothing is drawn on BBB, no "Add alert at $..." is left to press
//   R3  another chart on the page moves on: the menu stays
//   D1  a line being drawn by Ctrl+drag while the ticker moves: no line from AAA's price on BBB (CONTROL: it draws on AAA)
// Broken copies: sm1 the price is not kept with its ticker (N1) · sm2 nor with its chart (N3) · sm3 Clear acts whatever is on
// screen (C1) · sm4 the chart does not say its ticker moved (R2) · sm5 any chart's word closes the menu (R3) · sm6 no ticker on the drag (D1)
import { useEffect, useState } from 'react'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

const S = vi.hoisted(() => ({ calls: [], n: 0, ids: new Map(), live: new Map(), chart: null, charts: [] }))
vi.mock('lightweight-charts', async () => (await import('../testing/stockChartLibraryTrace')).recordingLibrary(S))
vi.mock('../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {}, status: 'idle' }) }))
vi.mock('../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../context/AuthContext', async () => {
  const { createContext } = await import('react')
  const me = { user: { id: 'u1' }, plan: 'pro', isPaid: true, loading: false }
  return { useAuth: () => me, useIsPaid: () => true, AuthContext: createContext(me) }
})
vi.mock('./chart/ChartToolbar', async (orig) => {
  const { forwardRef } = await import('react')
  return { ...(await orig()), default: forwardRef(function Bar() { return null }) }
})
// the app-root menu's journal side is not what is looked at here
vi.mock('../pages/journal-2-0/hooks/useJ2Settings', () => ({ default: () => ({ settings: {} }) }))
vi.mock('../pages/journal-2-0/hooks/useJ2SelectedAccount', () => ({ default: () => ({ accountId: 'a1', accounts: [] }) }))
vi.mock('../hooks/useFlagged', () => ({ useFlagged: () => ({ toggle: () => {}, isFlagged: () => false }) }))
vi.mock('../hooks/useTickerTags', () => ({ default: () => ({ getTag: () => null, setTag: () => {}, removeTag: () => {} }) }))
vi.mock('../hooks/useTagColors', () => ({ default: () => ({ tagColors: [] }) }))
vi.mock('../pages/journal-2-0/components/AddPositionModal', () => ({ default: () => null }))

const posts = []
const saved = {}
beforeAll(() => {
  for (const k of ['clientWidth', 'clientHeight']) saved[k] = Object.getOwnPropertyDescriptor(HTMLElement.prototype, k)
  saved.rect = Element.prototype.getBoundingClientRect
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { get() { return 900 }, configurable: true })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { get() { return 500 }, configurable: true })
  Element.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, right: 900, bottom: 500, width: 900, height: 500, x: 0, y: 0, toJSON() {} })
})
afterAll(() => {
  for (const k of ['clientWidth', 'clientHeight']) { if (saved[k]) Object.defineProperty(HTMLElement.prototype, k, saved[k]); else delete HTMLElement.prototype[k] }
  Element.prototype.getBoundingClientRect = saved.rect
  vi.unstubAllGlobals()
})
beforeEach(() => {
  localStorage.clear(); localStorage.setItem('uct.renderwindow.off', '1')
  Object.assign(S, { calls: [], n: 0, chart: null, charts: [] }); S.ids.clear(); S.live.clear()
  posts.length = 0
  vi.stubGlobal('fetch', vi.fn((url, init) => {
    if (init?.method === 'POST' && /watchlist-alerts/.test(String(url))) posts.push(JSON.parse(init.body))
    return Promise.resolve({ ok: true, status: 200, headers: { get: () => 'application/json' }, clone() { return this }, json: async () => ({ ok: true, id: 1 }), text: async () => '{}' })
  }))
})
afterEach(() => {
  cleanup()
  for (const s of ['AAA', 'BBB', 'CCC']) drawingsStore.clearAll(s)
  localStorage.clear()
})

const { default: StockChart } = await import('./StockChart')
const { default: GlobalAddPositionProvider } = await import('../pages/journal-2-0/GlobalAddPositionProvider')
const { mergeChartSettings } = await import('./chart/chartDefaults')
const drawingsStore = await import('./chart/drawingsStore')

const rowsAt = (mid) => Array.from({ length: 120 }, (_, i) => { const c = mid + (mid * 0.08) * Math.sin(i / 7); return { t: 1_700_000_000 + i * 86400, o: c - 0.4, h: c + 1, l: c - 1.2, c, v: 1e6 } })
const BARS = { AAA: rowsAt(100), BBB: rowsAt(500), CCC: rowsAt(20) }
const CS = mergeChartSettings(null)
const LIST = ['AAA', 'BBB']
let menu = null
const onMenu = (p) => { menu = p }

/** A chart and the list that moves it: ArrowDown steps it, a press on a row picks it. `lockWatermark` as every member's chart has it (pane/ChartPane.jsx):
 *  without it a press on the ticker's big letters moves those, and a Ctrl+drag that starts there draws nothing. `beside`: a second chart, on CCC. */
function Page({ own = false, beside = false }) {
  const [sym, setSym] = useState('AAA')
  const [other, setOther] = useState('CCC')
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'ArrowDown') setSym((s) => LIST[LIST.indexOf(s) + 1] || s) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const mount = (s, id) => (
    <div data-testid={id}>
      <StockChart sym={s} tf="D" barsOverride={BARS[s]} settingsOverride={CS} showDrawingTools lockWatermark {...(own ? { onBarContextMenu: onMenu } : {})}
        {...(beside ? { hotkeysActive: () => id === 'first' } : {})} />
    </div>
  )
  return (
    <>
      {LIST.map((s) => <button key={s} type="button" data-testid={`row-${s}`} onClick={() => setSym(s)}>row</button>)}
      <button type="button" data-testid="other-on" onClick={() => setOther('BBB')}>the other chart</button>
      {mount(sym, 'first')}
      {beside ? mount(other, 'second') : null}
      <GlobalAddPositionProvider />
    </>
  )
}
const step = (ms) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })
/** The candles on `chart` (the first one by default) are `sym`'s: its price at mid height is in that ticker's range. */
const candlesOf = (chart = S.charts[0]) => {
  for (const { s, kind, chart: c } of S.live.values()) if (kind === 'candle' && c === chart) return s.coordinateToPrice(200)
  return null
}
const drawn = (sym) => waitFor(() => {
  const p = candlesOf()
  expect(p).not.toBeNull()
  expect(Math.abs(p / BARS[sym][0].c - 1)).toBeLessThan(0.5)
}, { timeout: 8000 })
const start = async (props) => { render(<Page {...props} />); await drawn('AAA'); await step(100) }
const BY = {
  'an arrow key': () => act(async () => { fireEvent.keyDown(document.body, { key: 'ArrowDown' }) }),
  'a click on a row': () => act(async () => { fireEvent.click(screen.getByTestId('row-BBB')) }),
}
const goOn = async (by = 'an arrow key') => { await BY[by](); await drawn('BBB'); await step(100) }
const plot = (i = 0) => S.charts[i].chartElement()
const mouse = (y, i = 0) => act(() => { fireEvent.mouseMove(plot(i), { clientX: 300, clientY: y }) })
const altN = () => act(async () => { fireEvent.keyDown(document.body, { altKey: true, code: 'KeyN', key: 'n' }) })
const hint = () => screen.queryAllByText('Hover the chart, then press Alt+N').length
const rightClick = () => act(async () => { fireEvent.contextMenu(plot(), { clientX: 300, clientY: 200 }) })
// (peekDrawings: a ticker no chart shows is read from what is stored; the live snapshot is dropped with its last chart)
const lines = (sym) => drawingsStore.peekDrawings(sym)
const line = (price) => ({ type: 'horizontal', points: [{ price }], color: '#c9a84c', lineWidth: 1 })

describe('Alt+N, the price at the cursor', () => {
  it.each(Object.keys(BY))('N1 / N2 on to BBB by %s, the mouse at rest: no alert at AAA\'s price; moved on BBB: BBB\'s', async (by) => {
    await start()
    mouse(200)
    await altN()
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0].sym, 'CONTROL: it works on AAA').toBe('AAA')
    expect(posts[0].target_price).toBeLessThan(120)

    await goOn(by)
    await altN()
    await waitFor(() => expect(hint()).toBeGreaterThan(0))
    expect(posts, 'nothing sent for BBB').toHaveLength(1)

    mouse(201)
    await altN()
    await waitFor(() => expect(posts).toHaveLength(2))
    expect(posts[1].sym).toBe('BBB')
    expect(posts[1].target_price).toBeGreaterThan(400)
  }, 40000)

  it('N3 the mouse went on to another chart: the first one has no price at the cursor', async () => {
    await start({ beside: true })
    await waitFor(() => expect(candlesOf(S.charts[1])).not.toBeNull(), { timeout: 8000 })
    mouse(200, 0)
    await altN()
    await waitFor(() => expect(posts).toHaveLength(1))
    mouse(300, 1)
    await altN()
    await waitFor(() => expect(hint()).toBeGreaterThan(0))
    expect(posts).toHaveLength(1)
  }, 40000)
})

describe('a menu opened on AAA', () => {
  it('C1 a host\'s "Clear all drawings", pressed with BBB on screen: both tickers keep theirs', async () => {
    act(() => { drawingsStore.addDrawing('AAA', line(101)); drawingsStore.addDrawing('BBB', line(505)) })
    await start({ own: true })
    await rightClick()
    expect(menu.sym).toBe('AAA')
    expect(menu.hasDrawings, 'NON-VACUITY: the menu had a Clear row').toBe(true)
    const opened = menu
    await goOn()
    act(() => { opened.clearDrawings() })
    expect([lines('AAA').length, lines('BBB').length]).toEqual([1, 1])
    // CONTROL: a menu opened on BBB clears BBB's
    await rightClick()
    act(() => { menu.clearDrawings() })
    expect([lines('AAA').length, lines('BBB').length]).toEqual([1, 0])
  }, 40000)

  it('R1 CONTROL the app-root menu: "Draw line at $..." draws on AAA', async () => {
    await start()
    await rightClick()
    await act(async () => { fireEvent.click(await screen.findByText(/^Draw line at \$/)) })
    expect(lines('AAA')).toHaveLength(1)
    expect(lines('AAA')[0].points[0].price).toBeLessThan(120)
  }, 40000)

  it.each(Object.keys(BY))('R2 on to BBB by %s: the app-root menu is gone, and no line of AAA\'s price is drawn on BBB', async (by) => {
    await start()
    await rightClick()
    expect(await screen.findByText(/^Draw line at \$/), 'NON-VACUITY: the row was there').toBeTruthy()
    expect(screen.getByText(/Add alert at \$/)).toBeTruthy()
    // the event alone: a real press outside closes this menu by itself, a key pressed elsewhere does not
    await goOn(by)
    const row = screen.queryByText(/^Draw line at \$/)
    if (row) await act(async () => { fireEvent.click(row) })
    expect(lines('BBB')).toHaveLength(0)
    expect(lines('AAA')).toHaveLength(0)
    expect(screen.queryByRole('menu')).toBeNull()
  }, 40000)

  it('R3 another chart moves on: this one\'s menu stays', async () => {
    await start({ beside: true })
    await waitFor(() => expect(candlesOf(S.charts[1])).not.toBeNull(), { timeout: 8000 })
    // both charts have opened a menu once: each would say so when it moves
    await act(async () => { fireEvent.contextMenu(plot(1), { clientX: 300, clientY: 200 }) })
    await rightClick()
    expect(await screen.findByRole('menu', { name: 'Chart actions for AAA' })).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByTestId('other-on')) })
    await waitFor(() => expect(candlesOf(S.charts[1])).toBeGreaterThan(400), { timeout: 8000 })
    expect(screen.queryByRole('menu', { name: 'Chart actions for AAA' })).toBeTruthy()
  }, 40000)
})

describe('a line drawn by Ctrl+drag', () => {
  const at = (x, y, extra = {}) => ({ clientX: x, clientY: y, button: 0, pointerType: 'mouse', ctrlKey: true, bubbles: true, cancelable: true, ...extra })
  const fire = (target, type, init) => act(async () => { const e = new MouseEvent(type, init); Object.defineProperty(e, 'pointerType', { value: 'mouse' }); target.dispatchEvent(e) })

  it('D1 CONTROL it draws on AAA; the ticker moved under the drag: nothing on BBB', async () => {
    await start()
    await fire(plot(), 'pointerdown', at(300, 200))
    await fire(window, 'pointerup', at(400, 260))
    expect(lines('AAA'), 'CONTROL').toHaveLength(1)
    await fire(plot(), 'pointerdown', at(300, 200))
    await goOn()
    await fire(window, 'pointerup', at(400, 260))
    expect(lines('BBB')).toHaveLength(0)
    expect(lines('AAA')).toHaveLength(1)
  }, 40000)
})
