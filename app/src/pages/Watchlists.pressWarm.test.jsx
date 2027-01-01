/**
 * ⭐⭐ (2026-12-16, the live-market sweep of 12-16: 58 of 97 late row clicks had no hidden layer on the row, so the click was
 * the normal switch, and its row's request left at the click: the hover's warm is due 120 ms after the pointer entered, the
 * press came 60 ms after it) A MOUSE PRESS ON A ROW WARMS THAT ROW'S BARS AT ONCE (barsWarm prefetchBarOnIntent, `delay` 0),
 * at every linked chart's timeframe, whatever the press draws:
 *   W1 a left mouse press on another row warms it at every linked timeframe, with no debounce
 *   W2 ...also a press that draws nothing (a long frame just ended: #5217's busy rule; a slow PC's press is the same normal
 *      switch): its rows are on their way since the press
 *   W4 (2026-12-31, red first) the mouse comes to a row: the live prices of it and of the two rows on either side are asked for, on every
 *      linked timeframe, before its bars (useRowPress `near`, barsWarm rowsNear); a finger's row asks none
 *   W5 (2026-12-31, red first) ...those rows AS THEY LIE ON THE PAGE: a list sorted by its % change (every list, until its member picks a
 *      sort) and a scan's groups, whose own lines (a theme, a sector) are no tickers. The list's stored order named four other rows
 *   W3 CONTROL a press on the row shown, a touch press and a right press warm nothing at once (the hover's debounce only)
 * Mutation proof (remote): the press's warm loop removed -> W1, W2 red; moved below the busy/budget returns -> W2 red.
 */
import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, waitFor, act, fireEvent } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import { ChartsSymContext } from './charts/ChartsSymContext'

const SMALL = 12
const mkItems = (n, prefix) => Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}`, sym: `${prefix}${i}`, notes: '' }))

const hoisted = vi.hoisted(() => ({ prebuilt: [], intents: [], near: [], prices: {} }))
vi.mock('../components/mobile/RowSpark', () => ({ default: () => null }))
vi.mock('swr', () => ({
  default: (key) => {
    const k = Array.isArray(key) ? key[0] : key
    const path = typeof k === 'string' ? k.split('?')[0] : null
    if (path === '/api/watchlists?include_prebuilt=0') return { data: [], mutate: () => {} }
    if (path === '/api/watchlists/public') return { data: [], mutate: () => {} }
    if (path === '/api/watchlists/prebuilt') return { data: hoisted.prebuilt, mutate: () => {} }
    return { data: undefined, mutate: () => {} }
  },
  SWRConfig: ({ children }) => children,
}))
vi.mock('react-router-dom', () => ({ useNavigate: () => () => {} }))
const MOCK_USER = { id: 'u1', role: 'user', display_name: 'Pat' }
vi.mock('../context/AuthContext', async () => {
  const { createContext } = await import('react')
  return { useAuth: () => ({ user: MOCK_USER }), AuthContext: createContext({ user: MOCK_USER }) }
})
// the warmers in force before a chart registers the store's (utils/barsWarm: the legacy module, same names and arities)
vi.mock('../utils/prefetchBars', () => ({
  prefetchBars: () => {}, prefetchBarsToIDB: () => {}, prefetchAllTimeframes: () => {},
  prefetchBarOnIntent: (sym, tf, opts) => { hoisted.intents.push([sym, String(tf), opts?.delay ?? null]) },
  rowsNear: (sym, beside, tfs) => { hoisted.near.push([sym, beside, tfs]) },   // (the store's own: the legacy module has none)
  prefetchListAllTimeframes: () => {}, warmMemFromIDB: () => {}, prefetchVisibleList: () => {}, prewarmVisibleList: () => {},
}))
vi.mock('../hooks/useRealtimePrices', () => ({
  default: () => ({ prices: hoisted.prices, staleSymbols: new Set(), isStreaming: false, status: 'idle' }),
}))
vi.mock('../hooks/useBulkQuotes', () => ({ default: () => ({}) }))

const { default: Watchlists } = await import('./Watchlists')
const pb = await import('../components/chart/pressBoard')
const bv = await import('../components/chart/boardVisibility')
const { __resetPressClockForTests } = await import('../lib/pressClock')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

beforeEach(() => {
  try { localStorage.clear() } catch { /* private mode */ }
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) })))
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, value: 30 })
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, value: 400 })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, value: 600 })
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, value: 400 })
  HTMLElement.prototype.getBoundingClientRect = function () {
    return { top: 0, left: 0, bottom: 600, right: 400, width: 400, height: 600, x: 0, y: 0, toJSON() {} }
  }
  vi.stubGlobal('ResizeObserver', class {
    constructor(cb) { this.cb = cb }
    observe(el) { this.cb([{ target: el, contentRect: el.getBoundingClientRect() }], this) }
    unobserve() {}
    disconnect() {}
  })
  // jsdom without PointerEvent: React reads pointerType/button off the native event
  if (typeof window.PointerEvent !== 'function') {
    vi.stubGlobal('PointerEvent', class extends MouseEvent {
      constructor(type, init = {}) { super(type, init); this.pointerType = init.pointerType || '' }
    })
  }
  hoisted.prebuilt = [{ id: 'small', name: 'Small', items: mkItems(SMALL, 'D') }]
  hoisted.intents = []; hoisted.near = []; hoisted.prices = {}
  pb.__resetPressBoardForTests(); bv.__resetPressRenderForTests()
})
afterEach(() => { vi.unstubAllGlobals(); pb.__resetPressBoardForTests(); bv.__resetPressRenderForTests() })

function makeStore(v) {
  const subs = new Set()
  return { get: () => v, set: (x) => { v = x; for (const f of subs) f() }, sub: (f) => { subs.add(f); return () => subs.delete(f) } }
}
// the list's colour group: a 5m and a 60m chart linked to it (ChartsWorkspace registerGroupTf)
function Host({ store, list = { pickList: 'community:small', pickName: 'small' } }) {
  const sym = useSyncExternalStore(store.sub, store.get)
  const ctx = React.useMemo(() => ({ sym, setSym: store.set, tf: '5', tfs: ['5', '60'] }), [sym, store])
  return (
    <ChartsSymContext.Provider value={ctx}>
      <Watchlists embedded {...list} />
    </ChartsSymContext.Provider>
  )
}
const row = (container, s) => container.querySelector(`[data-watch-sym="${s}"]`)
const pointer = (el, init) => fireEvent.pointerDown(el, { bubbles: true, ...init })
const mount = async () => {
  const store = makeStore('D0')
  const view = render(<Host store={store} />)
  await waitFor(() => expect(view.container.querySelectorAll('[data-watch-sym]').length).toBe(SMALL))
  await act(async () => { await sleep(30) })
  hoisted.intents.length = 0
  return view
}
/** the warms asked with no debounce (a press's), as `sym tf` */
const pressed = () => hoisted.intents.filter(([, , d]) => d === 0).map(([s, tf]) => `${s} ${tf}`)

describe('a press on a watchlist row warms its bars at once', () => {
  it('W1 a left mouse press on another row warms it at every linked timeframe, with no debounce', async () => {
    const view = await mount()
    act(() => { pointer(row(view.container, 'D3'), { pointerType: 'mouse', button: 0 }) })
    expect(pressed(), 'asked in the press (the warm itself runs in a zero timer of its own)').toEqual(['D3 5', 'D3 60'])
  })

  it('W2 ...also a press that draws nothing (a long frame just ended)', async () => {
    const view = await mount()
    pb.noteLongFrame(performance.now())
    act(() => { pointer(row(view.container, 'D4'), { pointerType: 'mouse', button: 0 }) })
    expect(pb.pressBoardStats().busy, 'NON-VACUITY: the press drew nothing for the busy page').toBe(1)
    expect(pressed()).toEqual(['D4 5', 'D4 60'])
  })

  it('W4 (red first) the mouse comes to a row: its live price and those of the rows beside it', async () => {
    const view = await mount()
    __resetPressClockForTests()   // (the presses of the tests before: no row counts within a second of one, unless the mouse moved)
    hoisted.near.length = 0
    act(() => { fireEvent.pointerEnter(row(view.container, 'D7'), { pointerType: 'touch', clientX: 5, clientY: 5 }) })
    await act(async () => { await sleep(70) })
    expect(hoisted.near, 'a finger').toEqual([])
    act(() => { fireEvent.pointerEnter(row(view.container, 'D4'), { pointerType: 'mouse', clientX: 5, clientY: 5 }) })
    await act(async () => { await sleep(70) })
    expect(hoisted.near).toEqual([['D4', ['D5', 'D3', 'D6', 'D2'], ['5', '60']]])
  })

  const drawn = (view) => [...view.container.querySelectorAll('[data-watch-sym]')].map((r) => r.dataset.watchSym)
  const come = async (view, s) => {
    hoisted.near.length = 0
    act(() => { fireEvent.pointerEnter(row(view.container, s), { pointerType: 'mouse', clientX: 5, clientY: 5 }) })
    await act(async () => { await sleep(70) })
    return hoisted.near.map(([sym, beside]) => [sym, beside])
  }

  it('W5 (red first) the rows beside it are those on the page: a list sorted by its % change', async () => {
    // D0 D11 D1 D10 D2 D9 ... : the first half falls from the top, the second rises from the bottom
    for (let i = 0; i < SMALL; i++) hoisted.prices[`D${i}`] = { price: 10, change_pct: i < SMALL / 2 ? 20 - 2 * i : 2 * i - 3 }
    const view = await mount()
    __resetPressClockForTests()
    const rows = drawn(view), i = rows.indexOf('D4')
    expect(rows.join(), 'NON-VACUITY: not in the order the list is stored in').not.toBe(mkItems(SMALL, 'D').map((x) => x.sym).join())
    expect(await come(view, 'D4')).toEqual([['D4', [rows[i + 1], rows[i - 1], rows[i + 2], rows[i - 2]]]])
    expect([rows[i + 1], rows[i - 1]]).not.toEqual(['D5', 'D3'])
  })

  it('W5b ...and a scan\'s groups: the line of a group is no ticker', async () => {
    const list = { pickList: '__scan__', pickName: 'Up 4%', scanSymbols: ['CHIPS', 'BANKS'], scanGroups: { CHIPS: ['AMD', 'MRVL'], BANKS: ['JPM', 'BAC'] } }
    const view = render(<Host store={makeStore('AMD')} list={list} />)
    await waitFor(() => expect(drawn(view)).toEqual(['CHIPS', 'AMD', 'MRVL', 'BANKS']))   // (the first group opens by itself)
    act(() => { fireEvent.click(row(view.container, 'BANKS')) })
    await waitFor(() => expect(drawn(view)).toEqual(['CHIPS', 'BANKS', 'JPM', 'BAC']))
    __resetPressClockForTests()
    expect(await come(view, 'JPM')).toEqual([['JPM', ['BAC']]])
    hoisted.near.length = 0
    act(() => { fireEvent.pointerEnter(row(view.container, 'BANKS'), { pointerType: 'mouse', clientX: 5, clientY: 90 }) })
    await act(async () => { await sleep(70) })
    expect(hoisted.near, 'the line itself asks nothing').toEqual([])
  })

  it('W3 CONTROL a press on the shown row, a touch press and a right press warm nothing at once', async () => {
    const view = await mount()
    act(() => {
      pointer(row(view.container, 'D0'), { pointerType: 'mouse', button: 0 })
      pointer(row(view.container, 'D4'), { pointerType: 'touch', button: 0 })
      pointer(row(view.container, 'D5'), { pointerType: 'mouse', button: 2 })
    })
    expect(pressed()).toEqual([])
  })
})
