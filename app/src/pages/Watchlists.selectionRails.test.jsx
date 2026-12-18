/**
 * THE LIST'S SELECTION, RAILED BEFORE IT MOVES (2026-12-18, lever 2 spec: C:/uct-runs/builders/switch-in-flight/
 * lever2-selection-spec.md, step S0). Watchlists derives `selectedSym` in its render today; the refactor moves it to a
 * per-row subscription. These rails pin what the member sees and what the list sets off, on master FIRST, so every step
 * after must keep them green unchanged. (Scroll-into-view: Watchlists.scanRowsScroll; scan warm and holds:
 * Watchlists.scanwarm; the active list's next row: Watchlists.activePublish; Shift+F: Watchlists.flagkey; the mount:
 * Watchlists.reviewreturn; two rows re-render per press: Watchlists.rowRenders.)
 *   SR1 the arrow walk: each ArrowDown / ArrowUp sets the hub to the next / previous row, in order, from the selection
 *   SR2 a press made while the previous press's render is pending steps from THAT target (two presses in one task: two rows)
 *   SR3 a selection this list does not hold: an arrow does nothing here (no hub change, the key not taken)
 *   SR4 the dwell: one prefetchAllTimeframes(sym) SCAN_DWELL_MS (600) after the selection rests; none for a row left sooner
 *   SR5 group auto-expand: a selected member of a closed group opens that group (accordion), once per symbol; a member
 *       already shown in an open group leaves the groups as they are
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

const hoisted = vi.hoisted(() => ({ prebuilt: [], renders: new Map(), prices: {}, named: [], dwell: [] }))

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
  prefetchBars: () => {}, prefetchBarsToIDB: () => {}, prefetchAllTimeframes: (s) => { hoisted.dwell.push(s) },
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
  const sets = []
  return { sets, get: () => v, set: (x) => { sets.push(x); v = x; for (const f of subs) f() }, sub: (f) => { subs.add(f); return () => subs.delete(f) } }
}
function Host({ store, children }) {
  const sym = useSyncExternalStore(store.sub, store.get)
  const ctx = React.useMemo(() => ({ sym, setSym: store.set }), [sym, store])
  return <ChartsSymContext.Provider value={ctx}>{children}</ChartsSymContext.Provider>
}
const key = (k, o = {}) => { const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...o }); window.dispatchEvent(e); return e }

describe('the list selection, before it moves (S0 rails)', () => {
  beforeEach(() => { hoisted.prebuilt = [{ id: 'small', name: 'Small', items: mkItems(SMALL, 'D') }]; hoisted.named = []; hoisted.dwell = [] })
  const mount = async (sym = 'D0') => {
    const store = makeStore(sym)
    const view = render(<Host store={store}><Watchlists embedded pickList="community:small" pickName="small" activeRef={{ current: 'wl-a' }} widgetKey="wl-a" /></Host>)
    await waitFor(() => expect(view.container.querySelectorAll('[data-watch-sym]').length).toBe(SMALL))
    await act(async () => { await sleep(30) })
    store.sets.length = 0
    return { store, view }
  }

  it('SR1 the arrow walk sets the hub to the next / previous row, in order', async () => {
    const { store } = await mount('D0')
    for (let i = 0; i < 3; i++) await act(async () => { key('ArrowDown'); await sleep(30) })
    await act(async () => { key('ArrowUp'); await sleep(30) })
    expect(store.sets).toEqual(['D1', 'D2', 'D3', 'D2'])
    expect(store.get()).toBe('D2')
  })

  it('SR2 two presses in one task (the first one\'s render still pending) step two rows', async () => {
    const { store } = await mount('D2')
    await act(async () => { key('ArrowDown'); key('ArrowDown', { repeat: true }); await sleep(30) })
    expect(store.get()).toBe('D4')
    expect(store.sets).toEqual(['D3', 'D4'])
  })

  it('SR3 a selection this list does not hold: an arrow does nothing here', async () => {
    const { store } = await mount('D0')
    await act(async () => { store.set('ZZZ'); await sleep(30) })
    store.sets.length = 0
    let e
    await act(async () => { e = key('ArrowDown'); await sleep(30) })
    expect(store.sets).toEqual([])
    expect(e.defaultPrevented, 'the key is left to the list that holds the selection').toBe(false)
    // CONTROL: back on a row of its own, the same key walks
    await act(async () => { store.set('D5'); await sleep(30) })
    await act(async () => { e = key('ArrowDown'); await sleep(30) })
    expect(store.get()).toBe('D6')
    expect(e.defaultPrevented).toBe(true)
  })

  it('SR4 the dwell: one prefetch of every timeframe once the selection rests', async () => {
    const { store } = await mount('D0')
    await act(async () => { await sleep(700) })
    hoisted.dwell.length = 0
    await act(async () => { store.set('D3'); await sleep(200) })
    await act(async () => { store.set('D4'); await sleep(700) })
    expect(hoisted.dwell, 'D3 was left before it rested').toEqual(['D4'])
  })
})

describe('group auto-expand (S0 rails)', () => {
  // (MU sits in two groups; the member-to-group map keeps the LAST, MEMORY)
  const GROUPS = { SEMICONDUCTORS: ['AMD', 'MRVL', 'MU'], BIOTECHNOLOGY: ['VRTX'], MEMORY: ['MU'] }
  const shown = (c) => [...c.querySelectorAll('[data-watch-sym]')].map((el) => el.getAttribute('data-watch-sym'))
  it('SR5 a selected member of a closed group opens it, once; a member already shown leaves the groups as they are', async () => {
    const store = makeStore('NONE')
    const view = render(<Host store={store}><Watchlists embedded pickList="__scan__" pickName="UP 4%+" scanSymbols={Object.keys(GROUPS)} scanGroups={GROUPS} openFirstGroup activeRef={{ current: 'wl-g' }} widgetKey="wl-g" /></Host>)
    await act(async () => { await sleep(30) })
    expect(shown(view.container), 'NON-VACUITY: the top group opens first').toEqual(expect.arrayContaining(['AMD', 'MRVL']))
    expect(shown(view.container)).not.toContain('VRTX')
    await act(async () => { store.set('VRTX'); await sleep(30) })
    expect(shown(view.container)).toContain('VRTX')
    expect(shown(view.container), 'an accordion: the other group closes').not.toContain('AMD')
    await act(async () => { store.set('MRVL'); await sleep(30) })
    expect(shown(view.container)).toEqual(expect.arrayContaining(['AMD', 'MRVL']))
    expect(shown(view.container)).not.toContain('VRTX')
    // MU, shown in the OPEN group (SEMICONDUCTORS), though its mapped group is MEMORY: nothing moves (the MEMORY & HBM bug)
    await act(async () => { store.set('MU'); await sleep(30) })
    expect(shown(view.container)).toEqual(expect.arrayContaining(['AMD', 'MRVL', 'MU']))
  })
})
