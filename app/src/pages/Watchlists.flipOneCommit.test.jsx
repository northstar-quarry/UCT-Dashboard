/**
 * ⚡ (2026-11-30, the 40 ms flip program) AN ARROW FLIP ON /charts IS ONE COMMIT OF THE LIST. The board keeps the colour
 * group's symbol in a STORE (groupSymsStore.js), which React renders blocking even inside the press's transition, while
 * the list's own selection rode the transition (and an effect re-asserted it from the hub): the React profile build
 * (lib/reactProfHook.js) measured 2.1 Watchlists renders per flip, the first with the old row highlighted. The row now
 * is set in the same blocking render as the symbol where the hub is a store (`syncSym`), and a hub symbol set from
 * outside selects its row in the render that shows it.
 *   F1 a press over a store-backed hub: ONE commit of the list, and in it the new row is the selected one
 *   F2 a hub symbol set from outside (a chart's search) selects its row, in one commit
 * Mutation proof: the selection set inside the press's transition on a store hub -> F1 red; the hub's later symbols
 * selected in an effect again -> F2 red (2 commits, the first with the old row).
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
function Host({ store, onCommit }) {
  const sym = useSyncExternalStore(store.sub, store.get)
  const ctx = React.useMemo(() => ({ sym, setSym: store.set, syncSym: true }), [sym, store])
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

  it('F1 a press is ONE commit of the list, with the new row selected in it', async () => {
    const store = makeStore(null)
    const commits = []
    const view = render(<Host store={store} onCommit={(id, phase) => { if (phase !== 'mount') commits.push(selectedRow(document.body)) }} />)
    await waitFor(() => expect(view.container.querySelectorAll('[data-watch-sym]').length).toBe(SMALL))
    await act(async () => { await sleep(30) })
    await press()                                       // onto D0
    await press()                                       // D0 -> D1, settled
    expect(store.get()).toBe('D1')
    commits.length = 0
    await press()                                       // D1 -> D2
    expect(store.get()).toBe('D2')
    expect(commits, 'commits of the list for one press, each with the row it showed selected').toEqual(['D2'])
  })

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
})
