/**
 * ⚡ (2027-01-01) A CLICKED ROW IS MARKED RIGHT AFTER THE CHARTS' PICTURE, AS AN ARROW KEY'S IS (pages/Watchlists onRowSelect,
 * components/chart/pressSwitch pressRowAfterOn). Picked outright, the two rows whose mark moves were rendered and painted in the very
 * frame that shows the charts: 161 of 161 clicks of the traced runs, 0 of 94 arrows; slow PC, drawing plus screen 63 ms against 50.
 *   CM1 beside the board the charts have the name in the click's own task; the mark comes after it, on that row alone, and only the
 *       two rows render (a virtualized list, and one rendered outright)
 *   CM2 '0' in the browser's key, or the server's kill: the mark is drawn in the click's own task, as before
 *   CM3 an arrow pressed before the mark is drawn steps from the clicked row, never from the one before it
 *   CM4 two clicks in a row: the first row is never marked after the second was picked
 *   CM5 a name from outside (a chart's search) right after the click: the mark goes to that name
 *   CM6 a host without a store draws the mark in the click's own task, as before
 *   CM7 a busy page, where the transition does not get to its end: the mark is drawn right after the first frame all the same
 */
import React, { useSyncExternalStore } from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, waitFor, act } from '@testing-library/react'
import { ChartsSymContext } from './charts/ChartsSymContext'
import { createSymStore } from './charts/symStore'
import { PRESS_ROW_AFTER_KEY, __setPressRowAfterForTests } from '../components/chart/pressSwitch'
import { CHART_SPEED_COOKIE, __resetChartSpeedForTests } from '../lib/chartSpeed'

const mkItems = (n) => Array.from({ length: n }, (_, i) => ({ id: `S${i}`, sym: `S${i}`, notes: '' }))
const hoisted = vi.hoisted(() => ({ prebuilt: [], renders: new Map(), busy: null, unfinished: 0 }))

// A row's sparkline: it counts the row's renders. On the row named `busy` it also renders with every pick, in the pick's own lane, and that
// render never finishes (it suspends): a transition that does not get to its end, as on a page busy with everything else.
vi.mock('../components/mobile/RowSpark', async () => {
  const { useContext, useEffect, useState } = await import('react')
  const { ListSelectionContext } = await import('./watchlist/listSelection')
  const never = new Promise(() => {})
  return {
    default: function RowSpark({ sym }) {
      const list = useContext(ListSelectionContext)
      const [picks, setPicks] = useState(0)
      useEffect(() => list?.subscribe(() => { if (hoisted.busy === sym) setPicks((n) => n + 1) }), [list, sym])
      if (picks) { hoisted.unfinished += 1; throw never }
      hoisted.renders.set(sym, (hoisted.renders.get(sym) || 0) + 1)
      return null
    },
  }
})
vi.mock('swr', () => ({
  default: (key) => {
    const k = Array.isArray(key) ? key[0] : key
    const path = typeof k === 'string' ? k.split('?')[0] : null
    if (path === '/api/watchlists/prebuilt') return { data: hoisted.prebuilt, mutate: () => {} }
    if (path === '/api/watchlists/public') return { data: [], mutate: () => {} }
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
vi.mock('../utils/prefetchBars', () => ({
  prefetchBars: () => {}, prefetchBarsToIDB: () => {}, prefetchAllTimeframes: () => {}, prefetchBarOnIntent: () => {},
  prefetchListAllTimeframes: () => {}, warmMemFromIDB: () => {}, prefetchVisibleList: () => {}, prewarmVisibleList: () => {},
}))
vi.mock('../hooks/useRealtimePrices', () => ({
  default: () => ({ prices: {}, staleSymbols: new Set(), isStreaming: false, status: 'idle' }),
}))
vi.mock('../hooks/useBulkQuotes', () => ({ default: () => ({}) }))

const { default: Watchlists } = await import('./Watchlists')

const task = () => new Promise((r) => setTimeout(r, 0))
const microtasks = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }
const marked = (box) => [...box.querySelectorAll('[data-watch-sym][class*="listRowSelected"]')].map((e) => e.getAttribute('data-watch-sym')).join()
const chartOf = (box) => box.querySelector('[data-chart]')?.textContent
const click = (box, sym) => box.querySelector(`[data-watch-sym="${sym}"]`).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
const arrowDown = () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
const until = async (fn) => { for (let i = 0; i < 50 && !fn(); i++) await task() }
/** a new page load with this in the browser's key */
const page = (stored) => {
  if (stored === null) localStorage.removeItem(PRESS_ROW_AFTER_KEY); else localStorage.setItem(PRESS_ROW_AFTER_KEY, stored)
  __resetChartSpeedForTests(); __setPressRowAfterForTests(null)
}

const wasAct = globalThis.IS_REACT_ACT_ENVIRONMENT
beforeEach(() => {
  localStorage.clear()
  Object.assign(hoisted, { renders: new Map(), busy: null, unfinished: 0 })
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
  page(null)
})
afterEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = wasAct
  document.cookie = `${CHART_SPEED_COOKIE}=; max-age=0; path=/`
  page(null)
  vi.unstubAllGlobals()
})

/** A chart of the group: it reads the symbol as the board's charts do, and renders in the task that writes it. */
function Chart({ store }) {
  return <b data-chart="">{useSyncExternalStore(store.subscribe, store.get)}</b>
}
/** The /charts board beside the list: the symbol handed as a store, as WatchlistWidget does. */
function Board({ store, children }) {
  const ctx = React.useMemo(() => ({ get sym() { return store.get() }, symStore: store, setSym: (s) => store.set(s), tf: 'D' }), [store])
  return <ChartsSymContext.Provider value={ctx}><Chart store={store} />{children}</ChartsSymContext.Provider>
}

/** The list beside the board on its first row; from here on React runs as on a page, not under `act`. */
async function onFirstRow(rows) {
  hoisted.prebuilt = [{ id: 'l', name: 'L', items: mkItems(rows) }]
  const store = createSymStore(null)
  const { container } = render(<Board store={store}><Watchlists embedded pickList="community:l" pickName="L" /></Board>)
  await waitFor(() => expect(container.querySelectorAll('[data-watch-sym]').length).toBeGreaterThan(6))
  await act(async () => { arrowDown(); await new Promise((r) => setTimeout(r, 30)) })
  expect(marked(container)).toBe('S0')
  globalThis.IS_REACT_ACT_ENVIRONMENT = false
  hoisted.renders = new Map()
  return { box: container, store }
}

describe.each([['a virtualized list', 400], ['a list rendered outright', 12]])('a click beside the board: %s', (_, rows) => {
  it('CM1 the charts in the click\'s own task, the mark after it', async () => {
    const { box } = await onFirstRow(rows)
    click(box, 'S4')
    await microtasks()
    expect(chartOf(box), 'the charts waited').toBe('S4')
    expect(marked(box), 'the rows were rendered in the click\'s own task').toBe('S0')
    expect([...hoisted.renders.keys()]).toEqual([])
    await until(() => marked(box) === 'S4')
    expect(marked(box)).toBe('S4')
    expect([...hoisted.renders.entries()].sort(), 'the two rows, once each').toEqual([['S0', 1], ['S4', 1]])
  })

  it.each([['0 in the browser\'s key', () => page('0')],
    ['the server\'s kill', () => { document.cookie = `${CHART_SPEED_COOKIE}=0; path=/`; page('1') }]])('CM2 off by %s: the mark in the click\'s own task', async (__, off) => {
    const { box } = await onFirstRow(rows)
    off()
    click(box, 'S4')
    await microtasks()
    expect(chartOf(box)).toBe('S4')
    expect(marked(box)).toBe('S4')
  })

  it('CM3 an arrow before the mark is drawn steps from the clicked row', async () => {
    const { box, store } = await onFirstRow(rows)
    click(box, 'S4')
    await microtasks()
    expect(marked(box), 'NON-VACUITY: not drawn yet').toBe('S0')
    arrowDown()
    expect(store.get()).toBe('S5')
    await until(() => marked(box) === 'S5')
    expect(marked(box)).toBe('S5')
    expect(chartOf(box)).toBe('S5')
  })

  it('CM4 two clicks in a row: the first row is never marked', async () => {
    const { box } = await onFirstRow(rows)
    click(box, 'S4')
    await microtasks()
    click(box, 'S2')
    await microtasks()
    const seen = []
    await until(() => { seen.push(marked(box)); return marked(box) === 'S2' })
    await until(() => false)
    expect([...new Set(seen)]).toEqual(['S0', 'S2'])
    expect(marked(box)).toBe('S2')
  })

  it('CM5 a name from outside right after the click takes the mark', async () => {
    const { box, store } = await onFirstRow(rows)
    click(box, 'S4')
    store.set('S6')
    await until(() => marked(box) === 'S6')
    await until(() => false)
    expect(marked(box)).toBe('S6')
    expect(chartOf(box)).toBe('S6')
  })

  it('CM7 a busy page, the transition never gets to its end: the mark comes right after the first frame', async () => {
    const { box } = await onFirstRow(rows)
    hoisted.busy = 'S1'
    click(box, 'S4')
    await microtasks()
    expect(chartOf(box)).toBe('S4')
    expect(marked(box), 'drawn in the click\'s own task').toBe('S0')
    await until(() => marked(box) === 'S4')
    expect(hoisted.unfinished, 'NON-VACUITY: the transition was rendered and did not finish').toBeGreaterThan(0)
    expect(marked(box), 'the mark waits for the transition').toBe('S4')
  })
})

it('CM6 a host without a store: the mark in the click\'s own task, as before', async () => {
  hoisted.prebuilt = [{ id: 'l', name: 'L', items: mkItems(12) }]
  const ctx = { sym: null, setSym: () => {}, tf: 'D' }
  const { container: box } = render(<ChartsSymContext.Provider value={ctx}><Watchlists embedded pickList="community:l" pickName="L" /></ChartsSymContext.Provider>)
  await waitFor(() => expect(box.querySelectorAll('[data-watch-sym]').length).toBeGreaterThan(6))
  globalThis.IS_REACT_ACT_ENVIRONMENT = false
  click(box, 'S4')
  await microtasks()
  expect(marked(box)).toBe('S4')
})
