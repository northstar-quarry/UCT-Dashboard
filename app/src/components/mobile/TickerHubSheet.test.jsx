import { render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { vi, describe, beforeEach, beforeAll, expect, it } from 'vitest'

const navigateMock = vi.fn()
vi.mock('react-router-dom', async (orig) => ({ ...(await orig()), useNavigate: () => navigateMock }))
// Stub data hooks + the heavy/lazy chart + voice button so the sheet renders in isolation.
vi.mock('../../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: vi.fn() }) }))
vi.mock('../../hooks/useLivePrices', () => ({ default: () => ({ prices: {} }) }))
vi.mock('../../hooks/useWatchlistAlerts', () => ({
  default: () => ({ createAlert: vi.fn(), hasAlert: () => false }),
}))
vi.mock('../../hooks/useTickerTweets', () => ({ default: () => ({ data: [] }) }))
// The ticker menu (TickerActionsMenu) opens for real from Add to list; its tag hooks need no AuthProvider here.
vi.mock('../../hooks/useTickerTags', () => ({ default: () => ({ getTag: () => null, setTag: vi.fn(), removeTag: vi.fn() }) }))
vi.mock('../../hooks/useTagColors', () => ({ default: () => ({ tagColors: [] }) }))
// S7 filing-watch — stubbed for the pre-existing navigation/action tests below
// (they don't exercise it); a dedicated block further down drives the real
// hook shape to prove the Filings action itself.
const filingWatchMock = vi.hoisted(() => ({
  // The S7 gate now lives in useFilingWatch itself, so a mock of that hook
  // must say whether the feature exists. These suites are about the
  // control's BEHAVIOUR, so they run with it on; absence-when-off has its
  // own dedicated tests.
  enabled: true,
  watchState: vi.fn(() => 'NOT_WATCHING'),
  getWatch: vi.fn(() => null),
  createOrReactivate: vi.fn(),
  suspend: vi.fn(),
}))
vi.mock('../../hooks/useFilingWatch', () => ({ default: () => filingWatchMock }))
// The sheet now mounts ChartPane (the same chart /charts renders) instead of a
// bare StockChart. ChartPane is lazy + imports the very same StockChart module,
// so stubbing it here still covers the pane's inner chart.
vi.mock('../StockChart', () => ({ default: () => <div data-testid="stock-chart" /> }))
vi.mock('../voice/CompassAssistButton', () => ({ default: ({ label, className }) => <button className={className}>{label}</button> }))
// The canonical SymbolSearch component has its own dedicated coverage
// elsewhere; stub it here exactly as TickerPopup.test.jsx does so the Compare
// action can be exercised without its real dropdown/fetch machinery. The
// stub deliberately hands back a LOWERCASE comparator so these tests pin
// the sheet's own uppercasing, not SymbolSearch's.
vi.mock('../chart/SymbolSearch', () => ({
  default: ({ sym, onSymbolChange, displayLabel }) => (
    <button data-sym={sym == null ? '' : String(sym)} onClick={() => onSymbolChange('msft')}>{displayLabel || sym || 'search'}</button>
  ),
}))

import { TickerHubProvider, useTickerHub } from './TickerHubContext'
import TickerHubSheet from './TickerHubSheet'

// The real ChartPane is a large module graph: its first import takes ~20 s in this environment, longer than any
// reasonable findBy wait, so the sheet's lazy chart sat on "Loading chart…" and the test below never saw it. Load it
// once up front; the sheet's own lazy() then resolves at once and the test still checks the REAL pane (its TF row).
beforeAll(async () => { await import('../chart/pane/ChartPane') }, 120000)

function Opener() {
  const { openTicker } = useTickerHub()
  return <button onClick={() => openTicker('AAPL')}>open AAPL</button>
}

function OpenBrk() {
  const { openTicker } = useTickerHub()
  return <button onClick={() => openTicker('BRK-B')}>open BRK-B</button>
}

function Harness() {
  return (
    <MemoryRouter>
      <TickerHubProvider>
        <Opener />
        <TickerHubSheet />
      </TickerHubProvider>
    </MemoryRouter>
  )
}

test('is closed until a ticker is opened', () => {
  render(<Harness />)
  expect(screen.queryByText('AAPL')).toBeNull()
})

test('opens with header, action buttons, TF chips and Compass', async () => {
  render(<Harness />)
  fireEvent.click(screen.getByText('open AAPL'))
  expect(screen.getByText('AAPL')).toBeInTheDocument()
  expect(screen.getByText('Chart')).toBeInTheDocument()
  expect(screen.getByText('Alert')).toBeInTheDocument()
  // S7 filing watch — a DIFFERENT action from the price-alert "Alert" button above.
  expect(screen.getByText('Filings')).toBeInTheDocument()
  expect(screen.getByText('Flag')).toBeInTheDocument()
  expect(screen.getByText('Journal')).toBeInTheDocument()
  expect(screen.getByText('Research')).toBeInTheDocument()
  expect(screen.getByText('Ask the UCT Agent')).toBeInTheDocument()
  // ChartPane (the TF row's new home) is a lazy chunk, heavier than bare
  // StockChart was — under full-suite parallel load the Suspense fallback can
  // still be up when the default 1000ms findBy timeout fires, so give it real
  // headroom before asserting on timeframe labels it renders.
  await screen.findByTestId('stock-chart', {}, { timeout: 8000 })
  expect(screen.getByText('1W')).toBeInTheDocument()
  // The Compass button's label carries the app's compass icon, never an emoji.
  const ask = screen.getByRole('button', { name: 'Ask Compass about AAPL' })
  expect(ask.textContent).not.toMatch(/\p{Extended_Pictographic}/u)
  // ...and it is a quiet tile like the ones above it: without a class of its own it comes with a gold outline.
  expect(ask.className).toMatch(/askCompass/)
})

test('Chart action navigates to /charts', () => {
  render(<Harness />)
  fireEvent.click(screen.getByText('open AAPL'))
  fireEvent.click(screen.getByText('Chart'))
  expect(navigateMock).toHaveBeenCalledWith('/charts')
})

test('Alert action reveals an inline alert form', () => {
  render(<Harness />)
  fireEvent.click(screen.getByText('open AAPL'))
  fireEvent.click(screen.getByText('Alert'))
  expect(screen.getByPlaceholderText('$ price')).toBeInTheDocument()
  expect(screen.getByText('Set')).toBeInTheDocument()
})

// Lane R1 #3 (2026-12-22): Add to list has its own visible button beside Alert, opening the ticker menu on its picker.
test('Add to list is its own button beside Alert, and opens the ticker menu already on its list picker', async () => {
  render(<Harness />)
  fireEvent.click(screen.getByText('open AAPL'))
  const add = screen.getByTestId('hub-add-to-list')
  expect(add.textContent).toBe('Add to list')
  expect(add.previousElementSibling.textContent).toBe('Alert')
  expect(screen.queryByRole('textbox', { name: 'New list name' })).toBeNull()
  fireEvent.click(add)
  expect(await screen.findByRole('textbox', { name: 'New list name' })).toBeInTheDocument()
})

test('Research action navigates to the canonical /research/:sym route', () => {
  render(<Harness />)
  fireEvent.click(screen.getByText('open AAPL'))
  fireEvent.click(screen.getByText('Research'))
  expect(navigateMock).toHaveBeenCalledWith('/research/AAPL')
})

test('Ask AI action navigates to the same route with ?section=ai, never a second AI surface', () => {
  render(<Harness />)
  fireEvent.click(screen.getByText('open AAPL'))
  fireEvent.click(screen.getByText('Ask the UCT Agent'))
  expect(navigateMock).toHaveBeenCalledWith('/research/AAPL?section=ai')
})

test('Compare action reveals the "+ Compare" symbol picker', async () => {
  render(<Harness />)
  fireEvent.click(screen.getByText('open AAPL'))
  fireEvent.click(screen.getByText('Compare'))
  expect((await screen.findByRole('button', { name: '+ Compare' }))).toBeInTheDocument()
})

test('the Compare picker receives the real current sym, not null (Identity Normalization Hardening V1)', async () => {
  render(<Harness />)
  fireEvent.click(screen.getByText('open AAPL'))
  fireEvent.click(screen.getByText('Compare'))
  expect((await screen.findByRole('button', { name: '+ Compare' }))).toHaveAttribute('data-sym', 'AAPL')
})

test('picking a comparator navigates to the exact canonical compare route (uppercased) and closes the sheet', async () => {
  render(<Harness />)
  fireEvent.click(screen.getByText('open AAPL'))
  fireEvent.click(screen.getByText('Compare'))
  fireEvent.click((await screen.findByRole('button', { name: '+ Compare' })))
  expect(navigateMock).toHaveBeenCalledWith('/research/AAPL/compare/MSFT')
  // Sheet closes after navigating — same go() helper Research/Ask AI use.
  expect(screen.queryByText('AAPL')).toBeNull()
})

describe('S7 filing-watch action — distinct from the price Alert button', () => {
  beforeEach(() => {
    filingWatchMock.watchState.mockReset().mockReturnValue('NOT_WATCHING')
    filingWatchMock.enabled = true   // an OFF test must not leak forward
    filingWatchMock.getWatch.mockReset().mockReturnValue(null)
    filingWatchMock.createOrReactivate.mockReset()
    filingWatchMock.suspend.mockReset()
  })

  test('NOT_WATCHING: clicking Filings creates a watch for this sym', () => {
    render(<Harness />)
    fireEvent.click(screen.getByText('open AAPL'))
    fireEvent.click(screen.getByText('Filings'))
    expect(filingWatchMock.createOrReactivate).toHaveBeenCalledWith('AAPL')
    expect(filingWatchMock.suspend).not.toHaveBeenCalled()
  })

  test('ACTIVE: clicking Filings suspends the existing watch, never creates a second one', () => {
    filingWatchMock.watchState.mockReturnValue('ACTIVE')
    filingWatchMock.getWatch.mockReturnValue({ id: 'p1' })
    render(<Harness />)
    fireEvent.click(screen.getByText('open AAPL'))
    fireEvent.click(screen.getByText('Filings'))
    expect(filingWatchMock.suspend).toHaveBeenCalledWith('p1', 'AAPL')
    expect(filingWatchMock.createOrReactivate).not.toHaveBeenCalled()
  })

  test('SUSPENDED: clicking Filings reactivates via the same create call', () => {
    filingWatchMock.watchState.mockReturnValue('SUSPENDED')
    render(<Harness />)
    fireEvent.click(screen.getByText('open AAPL'))
    fireEvent.click(screen.getByText('Filings'))
    expect(filingWatchMock.createOrReactivate).toHaveBeenCalledWith('AAPL')
  })

  test('CREATING: the Filings action is disabled, no duplicate click fires a second request', () => {
    filingWatchMock.watchState.mockReturnValue('CREATING')
    render(<Harness />)
    fireEvent.click(screen.getByText('open AAPL'))
    const btn = screen.getByText('Filings').closest('button')
    expect(btn).toBeDisabled()
    fireEvent.click(btn)
    expect(filingWatchMock.createOrReactivate).not.toHaveBeenCalled()
  })

  test('DARK: with S7_FILING_WATCH_ENABLED off the Filings action is ABSENT', () => {
    // The price Alert button must survive: these are two different features
    // and the gate must not take the neighbour with it.
    filingWatchMock.enabled = false
    render(<Harness />)
    fireEvent.click(screen.getByText('open AAPL'))
    expect(screen.queryByText('Filings')).toBeNull()
    expect(screen.getByText('Alert')).toBeInTheDocument()
  })
})

test('a class-share symbol (BRK-B) reaches Research in its canonical hyphen form, unconverted', () => {
  render(
    <MemoryRouter>
      <TickerHubProvider>
        <OpenBrk />
        <TickerHubSheet />
      </TickerHubProvider>
    </MemoryRouter>,
  )
  fireEvent.click(screen.getByText('open BRK-B'))
  fireEvent.click(screen.getByText('Research'))
  expect(navigateMock).toHaveBeenCalledWith('/research/BRK-B')

})
