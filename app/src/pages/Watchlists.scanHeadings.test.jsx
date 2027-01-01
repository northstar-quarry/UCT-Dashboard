// The headings and the long texts of a scan's own columns (a past day's list, the Charts scanner), over the real list:
// a text column's heading stands left like its values, a heading too wide for its column ends in "…" instead of losing
// its first words, and a long value ends in "…" too. jsdom lays nothing out, so the last part reads the stylesheet.
// Scaffold copied from Watchlists.indicatorColumns.test.jsx. LOCAL, jsdom.
import fs from 'node:fs'
import path from 'node:path'
import { render, screen, waitFor, cleanup } from '@testing-library/react'
import { vi, beforeEach, afterEach, test, expect, describe } from 'vitest'

// ── Heavy leaves that never render in embedded mode but cost real import time ──
vi.mock('../components/StockChart', () => ({ default: () => null }))
vi.mock('../components/chart/SymbolSearch', () => ({ default: () => null }))
vi.mock('../components/CompanyLogo', () => ({ default: () => null }))
vi.mock('../utils/prefetchBars', () => ({
  prefetchBars: () => {}, prefetchBarsToIDB: () => {}, prefetchAllTimeframes: () => {},
  prefetchBarOnIntent: () => {}, prefetchListAllTimeframes: () => {}, warmMemFromIDB: () => {},
  prewarmVisibleList: () => {},
}))
vi.mock('../lib/chartReadoutStore', () => ({
  subscribeChartReadouts: () => () => {}, getChartReadout: () => null, hasFreshReadouts: () => false,
}))

// ── Data hooks ──
const WL = {
  id: 'wl1', name: 'Momentum Plays', description: '',
  items: [{ id: 'i1', sym: 'AAPL', notes: 'waiting on the 50d reclaim' }, { id: 'i2', sym: 'MSFT', notes: '' }],
}
const COMMUNITY_WL = {
  id: 'cw1', name: "Ravi's Board", description: '', owner_name: 'Ravi',
  items: [{ id: 'ci1', sym: 'TSLA', notes: 'his note, not yours' }],
}
const mutateMine = vi.fn()
// Prebuilt rows are swapped per test (an alias pick needs one carrying `alias`).
const hoisted = vi.hoisted(() => ({ prebuilt: [], role: 'user', copyOrLink: false, toggleShare: null, flagged: ['NVDA'] }))
// Keys are matched on the PATH: the prebuilt catalogue is now requested as the
// slim directory (`?include_items=0`), and a prebuilt list's MEMBERSHIP arrives
// through a separate array-keyed fetch. Matching whole URL strings made this mock
// silently answer `[]` the moment a flag was added — which is how the page under
// test lost its rows without any production code being wrong.
const _key = (k) => (typeof k === 'string' ? k.split('?')[0] : null)
vi.mock('swr', () => ({
  default: (key) => {
    if (_key(key) === '/api/watchlists') return { data: [WL], mutate: mutateMine }
    if (_key(key) === '/api/watchlists/public') return { data: [COMMUNITY_WL], mutate: () => {} }
    if (_key(key) === '/api/watchlists/prebuilt') return { data: hoisted.prebuilt, mutate: () => {} }
    return { data: undefined, mutate: () => {} }
  },
}))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'u1', role: hoisted.role, display_name: 'Pat' }, watchlistCopyOrLinkEnabled: hoisted.copyOrLink }),
}))
vi.mock('../hooks/useFlagged', () => ({
  useFlagged: () => ({
    flagged: hoisted.flagged, toggle: () => {}, remove: () => {}, isFlagged: () => false,
    isShared: false, toggleShare: (...a) => hoisted.toggleShare?.(...a), flaggedName: 'Flagged', renameFlagged: () => {},
  }),
}))
vi.mock('../hooks/useTickerTags', () => ({
  default: () => ({
    tags: {}, setTag: () => {}, removeTag: () => {}, getTag: () => null,
    shared: [], isColorShared: () => false, toggleShareColor: () => {}, communityTags: [],
  }),
}))
const createAlert = vi.fn()
vi.mock('../hooks/useWatchlistAlerts', () => ({
  default: () => ({
    alerts: [], createAlert, deleteAlert: () => {}, getAlertsForSym: () => [], hasAlert: () => false,
  }),
}))
vi.mock('../hooks/useTagColors', () => ({
  default: () => ({ tagColors: [], tagByKey: {}, setTagLabel: () => {} }),
}))
vi.mock('../hooks/usePreferences', () => ({
  default: () => ({ prefs: {}, setPref: () => {}, loading: false }),
  parsePref: (raw, fallback) => fallback,
}))
vi.mock('../hooks/useRealtimePrices', () => ({
  default: () => ({ prices: {}, isLoading: false, isStreaming: false, staleSymbols: new Set() }),
}))
vi.mock('../hooks/useWatchlistPerformance', () => ({ default: () => ({ perfData: {}, isLoading: false }) }))
vi.mock('../hooks/useWatchlistMeta', () => ({ default: () => ({ metaData: {}, isLoading: false }) }))
vi.mock('../hooks/useWatchlistThemes', () => ({ default: () => ({ themeData: {}, isLoading: false }) }))
vi.mock('../hooks/useWatchlistRsExit', () => ({ default: () => ({ rsExitData: {}, isLoading: false }) }))
vi.mock('../hooks/useBreakpoint', () => ({
  useIsTouch: () => false, useIsPhone: () => false, useIsTablet: () => false, useIsDesktop: () => true,
  useHasCoarsePointer: () => false, useHasNoHover: () => false,
}))
vi.mock('./charts/ChartsSymContext', () => ({
  ChartsSymContext: { Provider: ({ children }) => children },
  useChartsSym: () => ({ sym: null, setSym: () => {} }),
}))
const navigateMock = vi.fn()
vi.mock('react-router-dom', () => ({ useNavigate: () => navigateMock }))

const Watchlists = (await import('./Watchlists')).default

beforeEach(() => { localStorage.clear(); vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) }))) })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const SHAPES = 'Green Line Breakout, Advancing Structure, Square Box'
const COLUMNS = {
  'sc:base_structure': { label: 'Base Structure', short: 'Structure', text: true, width: 150, cells: { AAPL: { v: null, t: SHAPES, title: SHAPES } } },
  'sc:rs_new_high_before_price': { label: 'RS New High Before Price', short: 'RS New High Before Price', check: true, width: 132, cells: { AAPL: true } },
  'sc:beta': { label: 'Beta to SPY', short: 'Beta', text: false, width: 80, cells: { AAPL: { v: 1.2, t: '1.20' } } },
}
const show = async (widths = {}) => {
  localStorage.setItem('uct.watchlist.cols', JSON.stringify({ order: ['flag', 'sym', 'price', 'chg', 'mcap', 'sector', 'rsexit', 'mastack', ...Object.keys(COLUMNS)], widths }))
  render(<Watchlists embedded pickList="user:wl1" pickName="Momentum Plays" listView={{ type: 'scanner', color: 'N', key: 'x' }} scanColumns={COLUMNS} />)
  await waitFor(() => expect(head('sc:beta')).toBeTruthy())
}
const head = (key) => document.querySelector(`[data-col-key="${key}"]`)

describe("the headings of a scan's own columns", () => {
  test('a column of words is marked as one, so its heading stands left like its values; a number and a check are not', async () => {
    await show()
    const words = [...document.querySelectorAll('[data-col-key]')].filter((h) => h.hasAttribute('data-text')).map((h) => h.dataset.colKey)
    expect(words).toEqual(['sector', 'rsexit', 'mastack', 'sc:base_structure'])
  })

  test('a column of words keeps to the left without a word, too: no exit warning', async () => {
    await show()
    const dashes = [...document.querySelectorAll('span')].filter((e) => e.textContent === '—' && e.style.opacity === '0.4')
    expect(dashes.length).toBe(2)
    for (const dash of dashes) expect(dash.className).toMatch(/textCell/)
  })

  test('the words of a heading are a part of their own, the whole name is said on hover', async () => {
    await show()
    const long = head('sc:rs_new_high_before_price')
    expect(long.querySelector('[class*="hLabel"]').textContent).toBe('RS New High Before Price')
    expect(long.getAttribute('title')).toBe('RS New High Before Price')
    expect(head('sc:base_structure').getAttribute('title')).toBe('Base Structure')
    expect(head('price').hasAttribute('title')).toBe(false)
  })

  test("a list's own heading in its short form says the long one on hover, in its long form nothing", async () => {
    await show({ mcap: 50 })
    expect([head('mcap').textContent, head('mcap').getAttribute('title')]).toEqual(['Mkt Cap', 'Market Cap'])
    cleanup(); await show({ mcap: 90 })
    expect([head('mcap').textContent, head('mcap').getAttribute('title')]).toEqual(['Market Cap', null])
  })

  test('a long value is one line of text with the whole of it on hover', async () => {
    await show()
    const cell = screen.getByText(SHAPES)
    expect(cell.className).toMatch(/textCell/)
    expect(cell.getAttribute('title')).toBe(SHAPES)
    expect(cell.children.length).toBe(0)
  })
})

describe('what the stylesheet says about them', () => {
  const css = fs.readFileSync(path.join(import.meta.dirname, 'Watchlists.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, sel, body]) => [sel.trim(), body])
  const of = (name) => rules.filter(([sel]) => sel.split(',').some((s) => new RegExp(`\\.${name}(?![\\w-])\\s*$`).test(s.trim()))).map(([, body]) => body).join(';')

  test('the "…" of a long value and of a long heading', () => {
    for (const name of ['textCell', 'hLabel']) {
      expect(of(name), name).toMatch(/text-overflow:\s*ellipsis/)
      expect(of(name), name).toMatch(/overflow:\s*hidden/)
      expect(of(name), name).toMatch(/min-width:\s*0/)
      expect(of(name), `${name}: no "…" in a flex box`).not.toMatch(/display:\s*(inline-)?flex/)
    }
    expect(of('textCell')).toMatch(/display:\s*block/)
    expect(of('textCell')).toMatch(/white-space:\s*nowrap/)
  })

  test('what fits its column stays whole: the "…" comes where the padding begins, so there is none on the far side', () => {
    const own = (sel) => rules.filter(([s]) => s === sel).map(([, body]) => body).join(';')
    expect(own('.gridHead > span')).toMatch(/padding:\s*0\s*;/)
    expect(own('.textCell')).toMatch(/padding-right:\s*0\s*;/)
    expect(own(':global(.uct-frame) .gridHead > .hCol[data-text]')).toMatch(/padding:\s*0 0 0 7px\s*;/)
  })

  test('the exit warning, a dot beside its words, stays a row of two', () => {
    expect(of('rsExitCell')).toMatch(/display:\s*flex/)
    const at = (name) => rules.findLastIndex(([sel, body]) => sel === `.${name}` && /display:/.test(body))
    expect(at('rsExitCell'), 'it stands after the text cell it overrules').toBeGreaterThan(at('textCell'))
  })

  test('on the board a heading of words stands left', () => {
    const [, body] = rules.find(([sel]) => sel.endsWith('.gridHead > .hCol[data-text]')) || []
    expect(body).toMatch(/justify-content:\s*flex-start/)
  })
})
