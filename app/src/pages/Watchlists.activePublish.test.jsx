/**
 * ⛔ (2026-12-03, the owner's board on his own PC: Sunday Scans and an S&P 500 list on one colour; 10 of 10 arrows refused
 * 'shadow-other-row') ONLY THE ACTIVE LIST NAMES THE CHARTS' NEXT ROWS (publishScanNeighbors): another list holding the
 * symbol follows it but names nothing, or its neighbour replaces the one the member is walking to.
 *   A1 the active list (activeRef on its widgetKey, or no list marked yet) names its next row on a hub change
 *   A2 a list that is not the active one names nothing
 * Mutation proof: the isActiveWidget() gate removed -> A2 red.
 */
import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, waitFor, act } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import { ChartsSymContext } from './charts/ChartsSymContext'

const BIG = 400          // > VIRTUALIZE_MIN_ROWS
const SMALL = 12         // < VIRTUALIZE_MIN_ROWS
const mkItems = (n, prefix) => Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}`, sym: `${prefix}${i}`, notes: '' }))
const WITH_GAP = { order: ['flag', 'sym', 'price', 'vol', 'chg', 'gap'] }   // Gap %: a LIVE column of the library

const hoisted = vi.hoisted(() => ({ prebuilt: [], renders: new Map(), prices: {}, named: [] }))

vi.mock('../components/chart/neighborFrames', async (orig) => ({
  ...(await orig()),
  publishScanNeighbors: (c, ahead) => { hoisted.named.push([c, ...(ahead || []).slice(0, 1)]) },
}))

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
  prefetchBars: () => {}, prefetchBarsToIDB: () => {}, prefetchAllTimeframes: () => {},
  prefetchBarOnIntent: () => {}, prefetchListAllTimeframes: () => {}, warmMemFromIDB: () => {},
  prefetchVisibleList: () => {}, prewarmVisibleList: () => {},
}))
// A NEW prices object on every call, as a live feed hands one over on every tick: the rows' values must not
// depend on its identity.
vi.mock('../hooks/useRealtimePrices', () => ({
  default: () => ({ prices: { ...hoisted.prices }, staleSymbols: new Set(), isStreaming: false, status: 'idle' }),
}))
vi.mock('../hooks/useBulkQuotes', () => ({ default: () => ({}) }))

const { default: Watchlists } = await import('./Watchlists')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const press = async () => {
  await act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })) })
  await act(async () => { await sleep(30) })          // and whatever the press sets off
}
const mountedSyms = (container) => [...container.querySelectorAll('[data-watch-sym]')].map((el) => el.getAttribute('data-watch-sym'))
const rerendered = () => [...hoisted.renders.keys()].sort()

beforeEach(() => {
  try { localStorage.clear() } catch { /* private mode */ }
  hoisted.renders = new Map()
  hoisted.prices = {}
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


function makeStore(v) {
  const subs = new Set()
  return { get: () => v, set: (x) => { v = x; for (const f of subs) f() }, sub: (f) => { subs.add(f); return () => subs.delete(f) } }
}
function Host({ store, activeRef }) {
  const sym = useSyncExternalStore(store.sub, store.get)
  const ctx = React.useMemo(() => ({ sym, setSym: store.set }), [sym, store])
  return (
    <ChartsSymContext.Provider value={ctx}>
      <Watchlists embedded pickList="community:small" pickName="small" activeRef={activeRef} widgetKey="wl-a" />
    </ChartsSymContext.Provider>
  )
}

describe('the next rows a list names for the charts', () => {
  beforeEach(() => { hoisted.prebuilt = [{ id: 'small', name: 'Small', items: mkItems(SMALL, 'D') }]; hoisted.named = [] })
  const mount = async (activeRef) => {
    const store = makeStore('D0')
    const view = render(<Host store={store} activeRef={activeRef} />)
    await waitFor(() => expect(view.container.querySelectorAll('[data-watch-sym]').length).toBe(SMALL))
    await act(async () => { await sleep(30) })
    hoisted.named.length = 0
    return { store, view }
  }

  it('A1 the active list names its next row on a hub change (its own key, or none marked yet)', async () => {
    for (const ref of [{ current: 'wl-a' }, { current: null }]) {
      const { store, view } = await mount(ref)
      await act(async () => { store.set('D4'); await sleep(30) })
      expect(hoisted.named.some(([c, n]) => c === 'D4' && n === 'D5')).toBe(true)
      hoisted.named.length = 0
      view.unmount()
    }
  })

  it('A2 a list that is not the active one names nothing', async () => {
    const { store } = await mount({ current: 'wl-other' })
    await act(async () => { store.set('D4'); await sleep(30) })
    expect(hoisted.named).toEqual([])
  })
})
