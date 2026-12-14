/**
 * ⚡ (2026-11-30, the 40 ms flip program) A HUB SYMBOL SET FROM OUTSIDE THE LIST (a chart's typed search, another list on
 * the colour) SELECTS ITS ROW IN ONE COMMIT. The list re-asserted it in an effect: a second render and commit of the whole
 * page, the first with the old row selected. Now adjusted during render.
 *   F2 a hub symbol set from outside selects its row, in one commit
 *   F3 (2026-12-14, the flip floor) ...and the list's body runs ONCE for it: the selection is derived from the hub's
 *      changes (watchlist/hubSelection.js), never adjusted by a state update made while rendering, which made React run
 *      the whole body twice in every arrow press's key task; a row picked here after the hub moved is still kept
 * Mutation proof: the hub's later symbols selected in an effect again -> F2 red (2 commits, the first with the old row).
 *   The selection adjusted during render again (the two states of 2026-11-30) -> F3 red (two body runs).
 */
import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, waitFor, act } from '@testing-library/react'
import { Profiler, useSyncExternalStore } from 'react'
import { ChartsSymContext } from './charts/ChartsSymContext'

const BIG = 400          // > VIRTUALIZE_MIN_ROWS
const SMALL = 12         // < VIRTUALIZE_MIN_ROWS
const mkItems = (n, prefix) => Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}`, sym: `${prefix}${i}`, notes: '' }))
const WITH_GAP = { order: ['flag', 'sym', 'price', 'vol', 'chg', 'gap'] }   // Gap %: a LIVE column of the library

const hoisted = vi.hoisted(() => ({ prebuilt: [], renders: new Map(), prices: {} }))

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
  // (F3) the list's body calls it once per run: the count of body runs
  default: () => { hoisted.bodies = (hoisted.bodies || 0) + 1; return { prices: { ...hoisted.prices }, staleSymbols: new Set(), isStreaming: false, status: 'idle' } },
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
function Host({ store, onCommit }) {
  const sym = useSyncExternalStore(store.sub, store.get)
  const ctx = React.useMemo(() => ({ sym, setSym: store.set }), [sym, store])
  return (
    <ChartsSymContext.Provider value={ctx}>
      <Profiler id="wl" onRender={onCommit}>
        <Watchlists embedded pickList="community:small" pickName="small" />
      </Profiler>
    </ChartsSymContext.Provider>
  )
}
const selectedRow = (container) => {
  const el = container.querySelector('[data-watch-sym][class*="listRowSelected"]')
  return el ? el.getAttribute('data-watch-sym') : null
}

describe('a flip on a store-backed colour group', () => {
  beforeEach(() => { hoisted.prebuilt = [{ id: 'small', name: 'Small', items: mkItems(SMALL, 'D') }] })

  it('F2 a hub symbol set from outside selects its row in one commit', async () => {
    const store = makeStore(null)
    const commits = []
    const view = render(<Host store={store} onCommit={(id, phase) => { if (phase !== 'mount') commits.push(selectedRow(document.body)) }} />)
    await waitFor(() => expect(view.container.querySelectorAll('[data-watch-sym]').length).toBe(SMALL))
    await act(async () => { await sleep(30) })
    commits.length = 0
    await act(async () => { store.set('D7'); await sleep(30) })
    expect(commits).toEqual(['D7'])
  })

  it('F3 the list body runs once for a hub symbol set from outside; a pick made after it is kept', async () => {
    const store = makeStore(null)
    const commits = []
    const view = render(<Host store={store} onCommit={(id, phase) => { if (phase !== 'mount') commits.push(selectedRow(document.body)) }} />)
    await waitFor(() => expect(view.container.querySelectorAll('[data-watch-sym]').length).toBe(SMALL))
    await act(async () => { await sleep(30) })
    hoisted.bodies = 0
    commits.length = 0
    await act(async () => { store.set('D3'); await sleep(30) })
    expect(commits).toEqual(['D3'])
    expect(hoisted.bodies, 'the hub change ran the list body more than once (a state update while rendering)').toBe(1)
    // the member's own press from there: the row below, then the hub follows it (one more change, no undo)
    await press()
    expect(selectedRow(document.body)).toBe('D4')
    expect(store.get()).toBe('D4')
    // the hub goes back to a symbol it held before: a NEW hub change, selected again
    await act(async () => { store.set('D3'); await sleep(30) })
    expect(selectedRow(document.body)).toBe('D3')
    // an empty hub keeps the selection it had
    await act(async () => { store.set(null); await sleep(30) })
    expect(selectedRow(document.body)).toBe('D3')
  })
})
