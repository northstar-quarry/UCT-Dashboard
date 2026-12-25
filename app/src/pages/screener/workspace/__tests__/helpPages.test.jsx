// What Tools offers to read on a computer, and the list of keys: every key it names is pressed here, on a whole board,
// and must do what its row says. A row nobody presses fails the test by name.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
vi.mock('../../../charts/widgets/ChartWidget', async () => {
  const { useWorkspace } = await import('../../../charts/WorkspaceContext')
  // The region is the real pane's own (chart/pane/ChartPane.jsx); the last test here holds the two together.
  const Chart = ({ color }) => <div role="region" aria-label={`${useWorkspace().groupSyms[color] || ''} daily price chart`} tabIndex={0} data-testid={`chart-${color}`} data-sym={useWorkspace().groupSyms[color] || ''} />
  return { default: Chart }
})
vi.mock('../../../../components/StockChart', () => ({ default: () => null }))
vi.mock('../../../Watchlists', () => ({ default: () => null }))
vi.mock('../../shell/ScannerShell', () => ({ default: () => null }))
vi.mock('../../../../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {} }) }))
vi.mock('../../../../hooks/useNeighborWarm', () => ({ useNeighborWarm: () => {} }))
vi.mock('../../../../utils/prefetchBars', () => ({ prefetchBars: () => {}, prefetchBarsToIDB: () => {}, warmMemFromIDB: () => {}, prewarmVisibleList: () => {}, prefetchListDeep: () => {} }))
vi.mock('../../../../components/screener/MethodologyPanel', () => ({ default: () => <p>every column</p> }))
import PANE from '../../../../components/chart/pane/ChartPane.jsx?raw'
import ScreenerWorkspace from '../ScreenerWorkspace'
import { AuthContext } from '../../../../context/AuthContext'
import { approvedChecklist } from '../../../../components/howTo/howToChecklists'
import { readFlagged } from '../../../../hooks/flaggedStore'
import { __resetRevisionStateForTests } from '../../../../hooks/usePreferences'
import { __resetCountCache } from '../../focus/useLazyCounts'
import { META, installFetch, net, pin, prefPosts, resetNet } from '../../focus/__tests__/rsHarness'
import { PLAIN_STARTERS } from '../../focus/__tests__/rsScreensFixture'
import { WORKSPACE_PREF } from '../boardModel'
import { GROUPS, RESULTS } from '../widgetTypes'
import { analyze } from './fakeAnalyze'
import { SCREENER_BOARD_CHUNKS, preloadLazyChunks } from '../../../../testing/lazyChunks'

preloadLazyChunks(...SCREENER_BOARD_CHUNKS)

const [ONE] = PLAIN_STARTERS
const row = (ticker, price, sector) => ({ ticker, company: `${ticker} Inc`, price, sector, rs_rank: 90, chg_pct_1d: 1 })
const ROWS = [row('NVDA', 100, 'Technology'), row('LLY', 90, 'Healthcare'), row('AMD', 80, 'Technology')]
const W = (id, type, x, y, w, h, opts) => ({ id, type, x, y, w, h, color: 'A', ...(opts ? { opts } : {}) })
const WIDGETS = [
  W('w-r', RESULTS, 0, 0, 8, 10, { spec: ONE.spec, screen: { id: ONE.id, name: ONE.name, kind: 'starter', spec: ONE.spec }, rows: 'table', cols: ['price', 'rs_rank'] }),
  W('w-c', 'chart', 0, 10, 8, 10), W('w-g', GROUPS, 8, 0, 8, 10),
]
const BOARDS = [{ id: 'b-1', name: 'Mine', preset: null, changed: true, widgets: WIDGETS }, { id: 'b-2', name: 'Other', preset: null, changed: true, widgets: [] }]

const box = { clientWidth: 1200, clientHeight: 800 }
const real = Object.fromEntries(Object.keys(box).map(k => [k, Object.getOwnPropertyDescriptor(Element.prototype, k)]))
let added
beforeEach(() => {
  __resetCountCache(); __resetRevisionStateForTests(); localStorage.clear(); sessionStorage.clear(); resetNet()
  window.history.replaceState(null, '', '/screener')
  for (const [k, value] of Object.entries(box)) Object.defineProperty(Element.prototype, k, { configurable: true, get: () => value })
  net.starters = PLAIN_STARTERS
  net.meta = { ...META, filters: [...META.filters.map(f => ({ ...f, column: f.key })), { key: 'sector', column: 'sector', label: 'Sector', category: 'technical', type: 'enum', presets: [{ label: 'Any' }] }] }
  net.prefs = { [WORKSPACE_PREF]: JSON.stringify({ v: 1, boardId: 'b-1', settings: {}, boards: BOARDS }) }
  pin([ONE.id])
  installFetch()
  added = []
  const plain = globalThis.fetch
  const found = () => ROWS
  globalThis.fetch = vi.fn(async (u, o) => {
    const url = String(u)
    if (url === '/api/watchlists?include_prebuilt=0') return { ok: true, json: async () => ([{ id: 'wl-1', name: 'Core' }]) }
    if (/^\/api\/watchlists\/[^/]+\/items$/.test(url) && o?.method === 'POST') { added.push(JSON.parse(o.body)); return { ok: true, json: async () => ({}) } }
    if (url === '/api/screener/scan') return { ok: true, json: async () => ({ rows: ROWS, total: 3, page: 1 }) }
    if (url === '/api/screener/scan/batch') return { ok: true, json: async () => ({ scans: JSON.parse(o.body).specs.map(() => ({ rows: ROWS, total: 3, page: 1 })) }) }
    if (url === '/api/screener/analyze') return { ok: true, json: async () => ({ answers: JSON.parse(o.body).asks.map(a => analyze(a, found)) }) }
    return plain(u, o)
  })
})
const settle = ms => act(() => new Promise(r => setTimeout(r, ms)))
// A change waits half a second before it is saved; the page must still be there when it is.
afterEach(async () => { await settle(550); for (const [k, d] of Object.entries(real)) if (d) Object.defineProperty(Element.prototype, k, d) })

const Where = () => { const l = useLocation(); return <i data-testid="address">{l.pathname + l.search}</i> }
const open = async (auth = {}) => {
  render(<MemoryRouter initialEntries={['/screener']}><AuthContext.Provider value={{ user: { id: 'member-a' }, ...auth }}><SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><Where /><ScreenerWorkspace /></SWRConfig></AuthContext.Provider></MemoryRouter>)
  await screen.findByTestId('focus-row-LLY')
}
const widget = id => within(document.querySelector(`[data-widget-id="${id}"]`))
const list = () => widget('w-r').getByRole('grid', { name: 'Screen results' })
const key = (el, k, more) => fireEvent.keyDown(el, { key: k, ...more })
const chosen = () => list().querySelector('[aria-selected="true"]')?.dataset.testid.replace('focus-row-', '')
const tools = async name => { fireEvent.click(screen.getByRole('button', { name: 'Tools' })); fireEvent.click(await screen.findByRole('button', { name })) }
const sheet = name => screen.findByRole('dialog', { name })
const mover = () => widget('w-g').getByRole('button', { name: 'Move or resize Breakdown' })
const boxOf = () => { const { left, top, width, height } = document.querySelector('[data-widget-id="w-g"]').style; return { left, top, width, height } }
const said = words => expect(screen.getByTestId('board-said')).toHaveTextContent(words)
const column = name => within(list()).getByRole('columnheader', { name: new RegExp(name) })
const heads = () => within(list()).getAllByRole('columnheader').map(h => h.dataset.col).filter(Boolean)

// By heading and row, what pressing it must do. Each starts from a page just opened.
const DOES = {
  'A list': {
    'Move through it. Every widget of its color follows': async () => {
      for (const [k, to] of [['ArrowDown', 'LLY'], ['j', 'AMD'], ['k', 'LLY'], ['ArrowUp', 'NVDA']]) {
        key(list(), k)
        expect([k, chosen(), screen.getByTestId('chart-A').dataset.sym]).toEqual([k, to, to])
      }
    },
    'The next stock': () => { key(list(), ' '); expect([chosen(), screen.getByTestId('chart-A').dataset.sym]).toEqual(['LLY', 'LLY']) },
    'Open the stock’s menu, as a right-click does': () => { fireEvent.contextMenu(list()); expect(screen.getByRole('button', { name: 'Full Research' })).toBeInTheDocument() }, // what the browser sends for it
    'Open the stock on the Charts page': () => { key(list(), 'Enter'); expect(screen.getByTestId('address')).toHaveTextContent(/^\/charts\?.*NVDA/) },
    'Add the stock to your watchlist': async () => {
      await waitFor(() => expect(fetch.mock.calls.some(([u]) => String(u) === '/api/watchlists?include_prebuilt=0')).toBe(true))
      await settle(20)
      key(list(), 'w')
      await waitFor(() => expect(JSON.stringify(added)).toContain('NVDA'))
    },
    'Flag the stock, or take the flag off': () => {
      for (const flagged of [['NVDA'], []]) { key(list(), 'F', { shiftKey: true }); expect(readFlagged()).toEqual(flagged) }
    },
    'Open the filters': async () => { key(list(), '/'); await sheet('Filters') },
  },
  'A table’s column': {
    'Sort by it': () => { fireEvent.click(within(column('Price')).getAllByRole('button')[0]); expect(column('Price')).toHaveAttribute('aria-sort', expect.stringMatching(/ending$/)) },
    'Move it': async () => {
      expect(heads()).toEqual(['price', 'rs_rank'])
      key(within(column('Price')).getAllByRole('button')[0], 'ArrowRight', { altKey: true })
      await waitFor(() => expect(heads()).toEqual(['rs_rank', 'price']))
    },
  },
  'Breakdown, Spread, List scatter, Heat map and Matches by day': {
    'Step through what is drawn': async () => {
      const mark = await widget('w-g').findByRole('button', { name: /^Technology: 2/ })
      act(() => mark.focus())
      key(mark, 'ArrowDown')
      expect(document.activeElement).toHaveAccessibleName(/^Healthcare: 1/)
    },
    'Use the one you are on': async () => {
      fireEvent.click(await widget('w-g').findByRole('button', { name: /^Healthcare: 1/ })) // Enter on a button is a press
      expect(document.activeElement).toBeTruthy()
      await waitFor(() => expect(JSON.stringify(fetch.mock.calls.filter(([u]) => String(u).startsWith('/api/screener/scan')).map(([, o]) => o.body))).toContain('Healthcare'))
    },
  },
  'The board': {
    'On a chart: step through the list it follows': () => { for (const [k, to] of [['ArrowDown', 'LLY'], [' ', 'AMD'], ['ArrowUp', 'LLY']]) { key(screen.getByTestId('chart-A'), k); expect([k, chosen()]).toEqual([k, to]) } },
    'On a board’s tab: the board beside it': async () => { key(screen.getByRole('tab', { name: 'Mine' }), 'ArrowRight'); await waitFor(() => expect(screen.getByRole('tab', { name: 'Other' })).toHaveAttribute('aria-selected', 'true')) },
    'On a widget’s move button, which Tab reaches: move the widget': () => { expect(mover().tabIndex).toBe(0); const was = boxOf(); key(mover(), 'ArrowRight'); said('Breakdown moved right.'); expect(boxOf()).toEqual({ ...was, left: expect.not.stringMatching(was.left) }) },
    'On the same button: resize it, with any arrow key': () => { const was = boxOf(); key(mover(), 'ArrowDown', { shiftKey: true }); said('Breakdown is taller.'); expect(boxOf()).toEqual({ ...was, height: expect.not.stringMatching(was.height) }) },
  },
  Anywhere: {
    'Show this list': async () => { key(document.body, '?'); await sheet('Keyboard shortcuts') },
    'Close a menu, a window or this list': async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Tools' }))
      key(screen.getByRole('button', { name: /^Methodology/ }), 'Escape')
      expect(screen.queryByRole('button', { name: /^Methodology/ })).toBeNull()
      key(list(), '?')
      key(await sheet('Keyboard shortcuts'), 'Escape')
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Keyboard shortcuts' })).toBeNull())
    },
  },
}

describe('the list of keys', () => {
  test('names the keys that are pressed below, and no other', async () => {
    await open()
    await tools(/^Keyboard shortcuts/)
    const shown = within(await sheet('Keyboard shortcuts'))
    await shown.findByRole('heading', { name: 'A list' })
    expect(Object.fromEntries(shown.getAllByRole('region').map(r => [r.getAttribute('aria-label'), [...r.querySelectorAll('dd')].map(d => d.textContent)])))
      .toEqual(Object.fromEntries(Object.entries(DOES).map(([h, rows]) => [h, Object.keys(rows)])))
  })
  for (const [heading, rows] of Object.entries(DOES)) {
    for (const [does, press] of Object.entries(rows)) test(`${heading}: ${does}`, async () => { await open(); await press() })
  }
  test('"?" is not taken while typing, from a chart (which has its own list), or from a page opened over this one', async () => {
    await open()
    const heard = vi.fn(); window.addEventListener('keydown', heard)
    key(screen.getByTestId('chart-A'), '?')
    expect(heard, 'the chart hears it').toHaveBeenCalledTimes(1)
    const typed = document.createElement('input'); screen.getByTestId('screener-workspace').append(typed)
    key(typed, '?')
    typed.remove()
    await tools(/^Methodology/)
    key(await within(await sheet('Methodology')).findByText('every column'), '?')
    key(document.body, '?')
    await settle(50)
    expect(screen.queryByRole('dialog', { name: 'Keyboard shortcuts' })).toBeNull()
    expect(prefPosts(WORKSPACE_PREF)).toEqual([])
    key(await sheet('Methodology'), 'Escape')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    // Taken, it ends there: a chart beside the list would open its own list as well.
    heard.mockClear()
    key(list(), '?')
    expect(heard).not.toHaveBeenCalled()
    window.removeEventListener('keydown', heard)
  })
  test('a widget in a window of its own opens nothing here: the page is behind that window', async () => {
    const real = window.open, child = document.implementation.createHTMLDocument('')
    window.open = vi.fn(() => ({ document: child, closed: false, close: () => {}, focus: () => {}, addEventListener: () => {}, removeEventListener: () => {},
      getComputedStyle: () => ({ getPropertyValue: () => '' }), matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }), innerWidth: 900, innerHeight: 700, requestAnimationFrame: f => setTimeout(f, 0), cancelAnimationFrame: () => {} }))
    await open()
    fireEvent.click(widget('w-g').getByRole('button', { name: /own window|pop/i }))
    const mark = await waitFor(() => { const m = child.querySelector('[data-mark]'); expect(m).not.toBeNull(); return m })
    const broke = vi.fn(); window.addEventListener('error', broke)
    act(() => { mark.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true })) })
    await settle(50)
    window.open = real; window.removeEventListener('error', broke)
    expect(broke).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog', { name: 'Keyboard shortcuts' })).toBeNull()
  })
  test('a chart in use is known by its region, as the real chart names it', () => {
    expect(PANE).toMatch(/role="region"\s+aria-label=\{\[sym, tfSpokenLabel\(effectiveTf\), 'price chart'\]/)
  })
})

describe('the pages to read', () => {
  test('How to use it is offered where it is switched on, and nowhere else', async () => {
    await open({ howToChecklistsEnabled: true })
    const { title, steps } = approvedChecklist('screener.stocks')
    await tools(title)
    for (const step of steps) expect(within(await sheet(title)).getByText(step)).toBeInTheDocument()
  })
  test('switched off, Tools has the other three', async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Tools' }))
    const named = [...screen.getByRole('group', { name: 'Tools' }).querySelectorAll('button')].map(b => b.textContent)
    expect(named.slice(4)).toEqual(['MethodologyWhat every column means and where it comes from', 'Structure libraryEvery setup, and how it is found', 'Keyboard shortcutsOr press ?'])
    fireEvent.click(screen.getByRole('button', { name: /^Methodology/ }))
    expect(await within(await sheet('Methodology')).findByText('every column')).toBeInTheDocument()
  })
})
