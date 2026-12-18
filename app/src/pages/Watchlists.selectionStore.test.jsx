/**
 * ⭐ (2026-12-18, lever 2 S3, rail R7) A SWITCH ON A HOST THAT HANDS ITS SYMBOL AS A STORE (`symStore`: the /charts board's
 * WatchlistWidget) RENDERS THE TWO ROWS WHOSE SELECTION FLIPPED, AND NOT THE LIST'S BODY. The profile of a slow PC put the
 * Watchlists body at 3.4 ms of every click and 4.2 ms of every arrow, and ScanRows' at 1.3 ms, all for two rows' gold.
 *   R7a an arrow press: the list's body and ScanRows' body run 0 times; exactly the two rows render; the hub follows
 *   R7b a hub change from outside (a chart's search): the same, through the store
 *   R7c a small list (rows rendered outright): the same for a press and a hub change
 *   R7d a render of the list for anything else (a tick) still renders the rows whose quote changed, and only those
 *   R7e the selection's effects still run for a switch the body never saw: the dwell prefetch, once, after it rests
 * Counters: the list's body calls useRealtimePrices once per run (mocked); ScanRows calls useVirtualizer once per run
 * (wrapped); `RowSpark` (mocked) renders once per row render.
 */
import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, waitFor, act } from '@testing-library/react'
import { ChartsSymContext } from './charts/ChartsSymContext'
import { createSymStore } from './charts/symStore'

const BIG = 400          // > VIRTUALIZE_MIN_ROWS
const SMALL = 12         // < VIRTUALIZE_MIN_ROWS
const mkItems = (n, prefix) => Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}`, sym: `${prefix}${i}`, notes: '' }))

const hoisted = vi.hoisted(() => ({ prebuilt: [], renders: new Map(), prices: {}, bodies: 0, scanBodies: 0, dwell: [] }))

vi.mock('@tanstack/react-virtual', async (importOriginal) => {
  const real = await importOriginal()
  return { ...real, useVirtualizer: (o) => { hoisted.scanBodies += 1; return real.useVirtualizer(o) } }
})
vi.mock('../components/mobile/RowSpark', () => ({
  default: ({ sym }) => { hoisted.renders.set(sym, (hoisted.renders.get(sym) || 0) + 1); return null },
}))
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
vi.mock('../utils/prefetchBars', () => ({
  prefetchBars: () => {}, prefetchBarsToIDB: () => {}, prefetchAllTimeframes: (sym) => { hoisted.dwell.push(sym) },
  prefetchBarOnIntent: () => {}, prefetchListAllTimeframes: () => {}, warmMemFromIDB: () => {},
  prefetchVisibleList: () => {}, prewarmVisibleList: () => {},
}))
vi.mock('../hooks/useRealtimePrices', () => ({
  default: () => { hoisted.bodies += 1; return { prices: { ...hoisted.prices }, staleSymbols: new Set(), isStreaming: false, status: 'idle' } },
}))
vi.mock('../hooks/useBulkQuotes', () => ({ default: () => ({}) }))

const { default: Watchlists } = await import('./Watchlists')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const press = async () => {
  await act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })) })
  await act(async () => { await sleep(30) })
}
const mountedSyms = (container) => [...container.querySelectorAll('[data-watch-sym]')].map((el) => el.getAttribute('data-watch-sym'))
const rerendered = () => [...hoisted.renders.keys()].sort()
const selectedRow = (container) => {
  const el = [...container.querySelectorAll('[data-watch-sym][class*="listRowSelected"]')]
  return el.map((e) => e.getAttribute('data-watch-sym')).join()
}

beforeEach(() => {
  try { localStorage.clear() } catch { /* private mode */ }
  hoisted.renders = new Map()
  hoisted.prices = {}
  hoisted.dwell = []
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
})
afterEach(() => { vi.unstubAllGlobals() })

/** A host that hands the list its symbol as a store, as WatchlistWidget does; `tf` re-renders the list (a stand-in for
 *  any render of it that is not a switch). */
function StoreHost({ store, tf = 'D', children }) {
  const ctx = React.useMemo(() => ({ get sym() { return store.get() }, symStore: store, setSym: (s) => store.set(s), tf }), [store, tf])
  return <ChartsSymContext.Provider value={ctx}>{children}</ChartsSymContext.Provider>
}

async function mountOnFirstRow(listId) {
  const store = createSymStore(null)
  const list = <Watchlists embedded pickList={`community:${listId}`} pickName={listId} />
  const view = render(<StoreHost store={store}>{list}</StoreHost>)
  await waitFor(() => expect(view.container.querySelectorAll('[data-watch-sym]').length).toBeGreaterThan(0))
  await act(async () => { await sleep(30) })
  await press()                                        // onto the first row
  const mounted = mountedSyms(view.container)
  expect(mounted.length).toBeGreaterThan(4)
  hoisted.renders = new Map()
  hoisted.bodies = 0
  hoisted.scanBodies = 0
  return { ...view, store, list, mounted }
}

describe('a virtualized list on a store host', () => {
  beforeEach(() => { hoisted.prebuilt = [{ id: 'big', name: 'Big', items: mkItems(BIG, 'S') }] })

  it('R7a an arrow press renders the two rows, not the list\'s body nor ScanRows\'', async () => {
    const { container, store, mounted } = await mountOnFirstRow('big')
    expect(mounted.length).toBeLessThan(BIG / 2)       // it IS the virtualized path
    expect(selectedRow(container)).toBe('S0')
    await press()                                      // S0 -> S1
    expect(selectedRow(container)).toBe('S1')
    expect(store.get()).toBe('S1')
    expect(rerendered()).toEqual(['S0', 'S1'])
    expect(hoisted.bodies, 'the list\'s body ran for a press').toBe(0)
    expect(hoisted.scanBodies, 'ScanRows\' body ran for a press').toBe(0)
  })

  it('R7b a hub change from outside: the two rows, through the store', async () => {
    const { container, store } = await mountOnFirstRow('big')
    await act(async () => { store.set('S7'); await sleep(30) })
    expect(selectedRow(container)).toBe('S7')
    expect(rerendered()).toEqual(['S0', 'S7'])
    expect(hoisted.bodies).toBe(0)
    expect(hoisted.scanBodies).toBe(0)
    await press()                                      // and the walk goes on from there
    expect(selectedRow(container)).toBe('S8')
  })

  it('R7e the dwell prefetch runs for a selection the body never rendered, once it rests', async () => {
    const { store } = await mountOnFirstRow('big')
    await act(async () => { await sleep(700) })
    hoisted.dwell = []
    await press()                                      // S1, left at once
    await press()                                      // S2, rests
    await act(async () => { await sleep(700) })
    expect(hoisted.dwell).toEqual(['S2'])
    expect(store.get()).toBe('S2')
    expect(hoisted.bodies).toBe(0)
  })
})

describe('a small list on a store host', () => {
  beforeEach(() => { hoisted.prebuilt = [{ id: 'small', name: 'Small', items: mkItems(SMALL, 'D') }] })

  it('R7c a press and a hub change render the two rows, not the list\'s body', async () => {
    const { container, store, mounted } = await mountOnFirstRow('small')
    expect(mounted).toHaveLength(SMALL)
    await press()                                      // D0 -> D1
    expect(rerendered()).toEqual(['D0', 'D1'])
    hoisted.renders = new Map()
    await act(async () => { store.set('D9'); await sleep(30) })
    expect(selectedRow(container)).toBe('D9')
    expect(rerendered()).toEqual(['D1', 'D9'])
    expect(hoisted.bodies).toBe(0)
  })

  it('R7d a render of the list for anything else renders the rows whose quote changed, and only those', async () => {
    const { container, store, list, rerender } = await mountOnFirstRow('small')
    await press()                                      // D1, never rendered by the body
    hoisted.renders = new Map()
    hoisted.prices = { D5: { price: 11, change_pct: 1.5 } }
    rerender(<StoreHost store={store} tf="60">{list}</StoreHost>)
    await act(async () => { await sleep(30) })
    expect(hoisted.bodies).toBeGreaterThan(0)
    expect(rerendered()).toEqual(['D5'])
    expect(selectedRow(container)).toBe('D1')
  })
})
