// The Charts view mounts the REAL /charts Multi-Chart grid (only the canvas is stubbed): the
// screener host must supply everything the grid and its cells read, or a cell renders dead.
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { vi, afterEach, beforeEach, describe, expect, test } from 'vitest'
const hotkeys = vi.hoisted(() => ({}))
vi.mock('../../../../components/StockChart', () => ({
  default: p => { p.onBarsReady?.(); hotkeys[p.sym] = p.hotkeysActive; return <div data-testid="stockchart" data-sym={p.sym} data-tf={p.tf} /> },
}))
// (the warms are stubbed; a cell turning the page switches ticker through the real switch, which reads the rest)
vi.mock('../../../../utils/prefetchBars', async (importOriginal) => ({ ...(await importOriginal()), prefetchGridWarm: () => {}, prefetchBars: () => {}, prefetchBarsToIDB: () => {}, warmMemFromIDB: () => {}, prewarmVisibleList: () => {} }))
import ScreenerChartGrid from '../ScreenerChartGrid'
import { fitLayout } from '../useScreenerGrid'
import { WorkspaceContext } from '../../../charts/WorkspaceContext'
import SymbolSearch from '../../../../components/chart/SymbolSearch'
import { createRef } from 'react'
import { registerShortcuts } from '../../../command/shortcutRegistry'
import { AuthContext } from '../../../../context/AuthContext'

beforeEach(() => {
  localStorage.clear()
  globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => ({}) }))
})
const rows = n => Array.from({ length: n }, (_, i) => ({ ticker: `R${i}` }))

test('the real grid charts the first page of results through its mount queue', async () => {
  localStorage.setItem('uct.screener.gridLayout', '2x2')
  render(<MemoryRouter><AuthContext.Provider value={{ user: { role: 'member' } }}><SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
    <ScreenerChartGrid rows={rows(6)} total={6} hasMore={false} onLoadMore={() => {}} resetKey="k" />
  </SWRConfig></AuthContext.Provider></MemoryRouter>)
  // ≤3 at once, each slot freed by onBarsReady: all four land.
  await waitFor(() => expect(screen.getAllByTestId('stockchart')).toHaveLength(4))
  expect(screen.getAllByTestId('stockchart').map(c => c.dataset.sym)).toEqual(['R0', 'R1', 'R2', 'R3'])
  expect(screen.getByText(/1–4 of 6/)).toBeInTheDocument()
})

// The view's two window keys (PageDown/PageUp turn the page, Escape closes the layout menu)
// moved onto the shortcut registry; these keep what each key DOES on screen.
const mount = () => render(<MemoryRouter><AuthContext.Provider value={{ user: { role: 'member' } }}><SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
  <ScreenerChartGrid rows={rows(6)} total={6} hasMore={false} onLoadMore={() => {}} resetKey="k" />
</SWRConfig></AuthContext.Provider></MemoryRouter>)

test('PageDown and PageUp turn the page of charts from anywhere in the view', async () => {
  localStorage.setItem('uct.screener.gridLayout', '2x2')
  mount()
  await waitFor(() => expect(screen.getByText(/1–4 of 6/)).toBeInTheDocument())
  fireEvent.keyDown(document.body, { key: 'PageDown' })
  await waitFor(() => expect(screen.getByText(/5–6 of 6/)).toBeInTheDocument())
  fireEvent.keyDown(document.body, { key: 'PageUp' })
  await waitFor(() => expect(screen.getByText(/1–4 of 6/)).toBeInTheDocument())
})

test('PageDown typed in a text field leaves the page where it is', async () => {
  localStorage.setItem('uct.screener.gridLayout', '2x2')
  mount()
  await waitFor(() => expect(screen.getByText(/1–4 of 6/)).toBeInTheDocument())
  const input = document.createElement('input')
  document.body.appendChild(input)
  fireEvent.keyDown(input, { key: 'PageDown' })
  expect(screen.getByText(/1–4 of 6/)).toBeInTheDocument()
  input.remove()
})

test('Escape closes the layout menu', async () => {
  localStorage.setItem('uct.screener.gridLayout', '2x2')
  mount()
  // The layout menu's own toggle, by its accessible name (the current layout), not by aria-expanded alone.
  const toggle = await screen.findByRole('button', { name: /2×2/ })
  fireEvent.click(toggle)
  expect(screen.getByRole('dialog', { name: 'Grid size' })).toBeInTheDocument()
  fireEvent.keyDown(document.body, { key: 'Escape' })
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Grid size' })).not.toBeInTheDocument())
})

// Review M4: one key press is answered by the topmost surface only. A stand-in modal layer (what
// the command palette or a ticker popup is: role="dialog" aria-modal) opened over the surface, and
// a live video binding, are the two things that used to answer the same press as well.
const openModalLayer = () => {
  const el = document.createElement('div')
  el.setAttribute('role', 'dialog')
  el.setAttribute('aria-modal', 'true')
  document.body.appendChild(el)
  return () => el.remove()
}

test('Escape with a modal layer over the page leaves the menu; alone it closes the menu and nothing else', async () => {
  localStorage.setItem('uct.screener.gridLayout', '2x2')
  const videoEscape = vi.fn()
  const off = registerShortcuts({ 'video.escape': videoEscape })
  try {
    mount()
    fireEvent.click(await screen.findByRole('button', { name: /2×2/ }))
    expect(screen.getByRole('dialog', { name: 'Grid size' })).toBeInTheDocument()
    const close = openModalLayer()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(screen.getByRole('dialog', { name: 'Grid size' })).toBeInTheDocument()
    close()
    videoEscape.mockClear()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Grid size' })).not.toBeInTheDocument())
    expect(videoEscape).not.toHaveBeenCalled()
  } finally { off() }
})

// Review R1: a grid cell's type-to-search opens the Symbol Search modal over the board while the
// layout menu can still be open underneath. The search is a backdrop modal (aria-modal), so the
// menu's Escape stands down and the press closes only the search.
test('Escape with the Symbol Search modal open over the layout menu closes only the search', async () => {
  localStorage.setItem('uct.screener.gridLayout', '2x2')
  const search = createRef()
  render(<MemoryRouter><AuthContext.Provider value={{ user: { role: 'member' } }}><SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
    <ScreenerChartGrid rows={rows(6)} total={6} hasMore={false} onLoadMore={() => {}} resetKey="k" />
    <SymbolSearch ref={search} sym="R0" onSymbolChange={() => {}} />
  </SWRConfig></AuthContext.Provider></MemoryRouter>)
  fireEvent.click(await screen.findByRole('button', { name: /2×2/ }))
  expect(screen.getByRole('dialog', { name: 'Grid size' })).toBeInTheDocument()
  await act(async () => { search.current.openWith('N') })
  expect(screen.getByRole('dialog', { name: 'Symbol search' })).toBeInTheDocument()
  fireEvent.keyDown(document.activeElement || document.body, { key: 'Escape' })
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Symbol search' })).not.toBeInTheDocument())
  expect(screen.getByRole('dialog', { name: 'Grid size' })).toBeInTheDocument()
})

// One list on a Screener board shown as charts (workspace/ResultsWidget.jsx).
describe('as a list on a board', () => {
  const box = { clientWidth: 700, clientHeight: 480 }
  const real = Object.fromEntries(Object.keys(box).map(k => [k, Object.getOwnPropertyDescriptor(Element.prototype, k)]))
  beforeEach(() => { for (const [k, value] of Object.entries(box)) Object.defineProperty(Element.prototype, k, { configurable: true, get: () => value }) })
  afterEach(() => { for (const [k, d] of Object.entries(real)) Object.defineProperty(Element.prototype, k, d) })
  const ui = own => <MemoryRouter><AuthContext.Provider value={{ user: { role: 'member' } }}><SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
    <ScreenerChartGrid rows={rows(9)} total={9} hasMore={false} onLoadMore={() => {}} resetKey="k" own={{ layout: undefined, onLayout: () => {}, onPick: () => {}, to: null, keys: true, ...own }} />
  </SWRConfig></AuthContext.Provider></MemoryRouter>
  const syms = () => screen.getAllByTestId('stockchart').map(c => c.dataset.sym)

  test('it opens on as many charts as fit, and its own size is the widget\'s, not the page\'s', async () => {
    localStorage.setItem('uct.screener.gridLayout', '3x3')
    const onLayout = vi.fn()
    const { rerender } = render(ui({ onLayout }))
    await waitFor(() => expect(syms()).toEqual(['R0', 'R1', 'R2', 'R3']))
    expect(screen.queryByRole('button', { name: 'Fit to size' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Charts shown: as many as fit' }))
    fireEvent.click(screen.getByLabelText('1 × 3 · 3 charts'))
    expect(onLayout).toHaveBeenCalledWith('1x3')
    expect(localStorage.getItem('uct.screener.gridLayout')).toBe('3x3')
    rerender(ui({ onLayout, layout: '1x3' }))
    await waitFor(() => expect(syms()).toEqual(['R0', 'R1', 'R2']))
    fireEvent.click(screen.getByRole('button', { name: 'Fit to size' }))
    expect(onLayout).toHaveBeenLastCalledWith(null)
  })
  test('a chart that is pressed says its stock, and a stock picked elsewhere turns to its page', async () => {
    const onPick = vi.fn()
    const { rerender } = render(ui({ onPick, to: 'R1' }))
    await waitFor(() => expect(syms()).toHaveLength(4))
    fireEvent.pointerDown(screen.getAllByTestId('stockchart')[2])
    expect(onPick).toHaveBeenCalledWith('R2')
    rerender(ui({ onPick, to: 'R6' }))
    await waitFor(() => expect(syms()).toEqual(['R4', 'R5', 'R6', 'R7']))
    fireEvent.click(screen.getByRole('button', { name: 'Previous charts' }))
    await waitFor(() => expect(syms()).toEqual(['R0', 'R1', 'R2', 'R3'])) // paging away is not undone by the stock still picked
  })
  test('PageDown is for the list in use only', async () => {
    const { rerender } = render(ui({ keys: false }))
    await waitFor(() => expect(syms()).toHaveLength(4))
    fireEvent.keyDown(document.body, { key: 'PageDown' })
    expect(screen.getByText(/1–4 of 9/)).toBeInTheDocument()
    rerender(ui({ keys: true }))
    fireEvent.keyDown(document.body, { key: 'PageDown' })
    await waitFor(() => expect(screen.getByText(/5–8 of 9/)).toBeInTheDocument())
  })
  test('beside other charts the keyboard goes to the one under the pointer', async () => {
    const turn = { current: 'the big chart' }, onLayout = vi.fn()
    const { unmount } = render(<WorkspaceContext.Provider value={{ activeChartRef: turn }}>{ui({ onLayout })}</WorkspaceContext.Provider>)
    await waitFor(() => expect(syms()).toHaveLength(4))
    const hot = () => ['R0', 'R1', 'R2', 'R3'].map(s => hotkeys[s]())
    const cycle = () => fireEvent.keyDown(document.body, { code: 'Backslash', key: '\\', altKey: true })
    cycle()
    expect(onLayout).not.toHaveBeenCalled()
    expect(hot()).toEqual([false, false, false, false])
    fireEvent.pointerEnter(screen.getByTestId('focus-chart-grid'))
    expect(hot()).toEqual([true, false, false, false])
    cycle()
    expect(onLayout).toHaveBeenCalledTimes(1)
    unmount()
    expect(turn.current).toBeNull()
  })
  test('how many fit', () => {
    expect([[300, 200], [700, 480], [816, 357], [1070, 780], [1600, 1200], [0, 0]].map(([w, h]) => fitLayout(w, h))).toEqual(['1x1', '2x2', '1x2', '3x3', '3x3', '1x1'])
  })
})
