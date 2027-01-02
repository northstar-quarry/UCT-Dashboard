import { act, cleanup, render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Outlet, Routes, Route } from 'react-router-dom'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { standAt } from '../../../../testing/clock'
import PositionDetailPage, { combinePositions, idsBySide } from './PositionDetailPage'
import { MQ } from '../../../../styles/breakpoints'
import { preloadLazyChunks } from '../../../../testing/lazyChunks'

standAt('2026-12-28T15:00:00Z')

// The chart both pages load lazily, loaded before the first wait on it (src/testing/lazyChunks.js).
preloadLazyChunks('tradeChartPane')

const navigateMock = vi.fn()
vi.mock('react-router-dom', async (orig) => ({ ...(await orig()), useNavigate: () => navigateMock }))

// The page now mounts ChartPane (the same chart /charts renders) instead of a
// bare StockChart. ChartPane is lazy + imports the very same StockChart module,
// so stubbing it here still covers the pane's inner chart.
vi.mock('../../../../components/StockChart', () => ({
  default: ({ sym, tf, ...rest }) => (
    <div data-testid="chart" data-cover={['hideWatermark', 'hideLegend', 'hideScaleToggle'].filter((k) => rest[k]).concat(rest.showRangeSelector === false ? 'noRange' : []).join(' ')}>{sym}:{tf}</div>
  ),
}))
vi.mock('../../../../components/CompanyLogo', () => ({
  default: ({ sym }) => <span data-testid={`logo-${sym}`} />,
}))
// ChartPane calls useFlagged() (Shift+F flag toast, flag button state).
//
// ⚰️ THIS SAID useFlagged "reads useAuth()", AND THAT IS THE BUG. It reads
// `useContext(AuthContext)` — the CONTEXT OBJECT — so the mock stubbed the wrong
// export and vitest refused the module by name. The page then rendered NOTHING
// and the failures read as missing UI rather than a missing mock export.
// (The same stale sentence, and the same 24-case outage, in TradeDetailPage.)
//
// ⭐ A REAL CONTEXT so `useContext` returns a value instead of `undefined`, and
// its default agrees with `useAuth()` about being logged out — two mocks that
// disagreed on that would be a second authority over one fact.
vi.mock('../../../../context/AuthContext', async () => {
  const { createContext } = await import('react')
  return {
    useAuth: () => ({ user: null }),
    AuthContext: createContext({ user: null }),
  }
})
// The canonical SymbolSearch component has its own dedicated coverage
// elsewhere; stub it here exactly as TickerPopup.test.jsx does so the Compare
// action can be exercised without its real dropdown/fetch machinery. The
// stub deliberately hands back a LOWERCASE comparator so these tests pin
// this page's own uppercasing, not SymbolSearch's.
vi.mock('../../../../components/chart/SymbolSearch', () => ({
  default: ({ sym, onSymbolChange, displayLabel }) => (
    <button data-sym={sym == null ? '' : String(sym)} onClick={() => onSymbolChange('msft')}>{displayLabel || sym || 'search'}</button>
  ),
}))
vi.mock('../../../../hooks/useFundamentalSnapshot', () => ({
  default: () => ({
    data: {
      name: 'Apple Inc.',
      sector: 'Technology',
      industry: 'Consumer Electronics',
      about: 'Apple designs consumer electronics.',
      composite: 92,
      metrics: { market_cap: '$3.30T', pe_forward: 28.5, div_yield_pct: 0.5, week52_high: 260, week52_low: 164 },
    },
    isLoading: false,
  }),
}))
vi.mock('../../../../hooks/useRealtimePrices', () => ({
  default: () => ({ prices: world.prices || { AAPL: { price: 110, change_pct: 2, prev_close: 107.84 } }, isStreaming: true }),
}))
vi.mock('../../../../hooks/useEarningsTable', () => ({
  default: () => ({
    data: {
      quarterly: [
        { label: 'Q1 26', eps_actual: 2.4, eps_estimate: 2.2, eps_surprise_pct: 9.1 },
      ],
    },
  }),
}))
const AAPL = { id: 1, symbol: 'AAPL', side: 'Long', shares: 10, entryPrice: 100, stopPrice: 95, entryDate: '2026-06-01' }
const MSFT = { id: 7, symbol: 'MSFT', side: 'Long', shares: 3, entryPrice: 400, stopPrice: 380, entryDate: '2026-06-01' }
const CALL = {
  id: 'o1', status: 'open', underlying: 'AAPL', strategyType: 'long_call', netEntry: 400, brokerCurrentValue: 600, entryDate: '2026-06-01', fees: 0,
  legs: [{ legIndex: 0, side: 'buy', contractType: 'call', strike: 110, expiration: '2099-10-16', qty: 2, entryPrice: 2 }],
}
const ended = (id, status, more) => ({ ...CALL, id, status, result: 'Loss', closedAt: '2026-06-20', netExit: 0, pnlDollar: -400, pnlPercent: -1, legs: [{ ...CALL.legs[0], exitPrice: 0 }], ...more })
const world = vi.hoisted(() => ({ positions: [], strategies: [], refresh: null, refreshTrades: null, told: null, allAccounts: false, lost: [], prices: null, chosen: null }))
// what a hook answers when its read failed (`world.lost` names the reads)
const said = vi.hoisted(() => (what) => (world.lost.includes(what) ? { error: new Error('500'), failed: true } : { error: null, failed: false }))
vi.mock('../../hooks/useJ2Positions', () => ({ default: () => ({ positions: world.lost.includes('positions') ? [] : world.positions, isLoading: false, ...said('positions'), refresh: world.refresh }) }))
vi.mock('../../hooks/useJ2OptionStrategies', () => ({
  default: ({ status } = {}) => ({ strategies: world.strategies.filter((s) => (status === 'ended' ? s.status !== 'open' : s.status === status)), isLoading: false, ...said(status), refresh: world.refresh }),
}))
vi.mock('../../hooks/useJ2OptionMarks', () => ({ default: () => ({ marks: null }) }))
vi.mock('../TradeDrawer', () => ({ default: ({ trade }) => (trade ? <div role="dialog" aria-label="option trade">{trade.symbol}</div> : null) }))
beforeEach(() => Object.assign(world, { allAccounts: false, positions: [AAPL, MSFT], strategies: [], refresh: vi.fn(async () => {}), refreshTrades: vi.fn(async () => {}), told: vi.fn(), lost: [], prices: null, chosen: null }))
vi.mock('../../hooks/useJ2Trades', () => ({
  default: () => ({
    trades: world.lost.includes('trades') ? [] : [
      {
        id: 't1', symbol: 'AAPL', side: 'Long', shares: 5, entryPrice: 90, exitPrice: 95,
        entryDate: '2026-05-01', exitDate: '2026-05-10', pnlDollar: 25, setup: 'VCP',
      },
      { id: 't2', symbol: 'MSFT', side: 'Long', shares: 1, entryPrice: 1, exitPrice: 2, pnlDollar: 1 },
    ],
    isLoading: false, ...said('trades'), refresh: world.refreshTrades,
  }),
}))
vi.mock('../../hooks/useJ2SelectedAccount', () => ({
  default: () => ({
    accountId: 'a1',
    account: { id: 'a1', balanceSource: 'broker', brokerTotalEquity: 11000 },
    accounts: [{ id: 'a1', accountSize: 11000 }, { id: 'a2', accountSize: 44000 }],
    isAllAccounts: world.allAccounts,
    ...world.chosen,
  }),
}))

// Attention Signal Propagation V1 — same hook PortfolioAttentionBanner uses,
// reused verbatim (no new endpoint). Defaults to an empty map so every
// pre-existing test in this file (none of which cares about Attention) sees
// no change; the dedicated describe block below overrides per test.
const mockUseAttention = vi.fn(() => ({ attention: {}, isLoading: false, error: null }))
vi.mock('../../hooks/useJ2PositionsAttention', () => ({
  default: () => mockUseAttention(),
}))

const swrData = {
  '/api/bars/AAPL?tf=D&bars=30': {
    bars: [
      { t: 1, o: 100, h: 105, l: 99, c: 104, v: 1_000_000 },
      { t: 2, o: 104, h: 111, l: 103, c: 110, v: 2_000_000 },
    ],
  },
  '/api/chart-news/AAPL?days=30': {
    news: [{ headline: 'Apple ships widget', source: 'CNBC', url: 'https://x.test/a', time_published: 1750000000 }],
  },
  '/api/earnings/analyst-grades/AAPL': {
    consensus: { strongBuy: 12, buy: 8, hold: 5, sell: 3, strongSell: 2, total: 30, label: 'Buy' },
    price_target: { consensus: 250 },
  },
  // P1-19 fix: LinkedNotesPanel's own useSWR call resolves through this same
  // mocked 'swr' module -- AAPL's fixture position id is 1 (see
  // useJ2Positions mock above), so this is the exact key it computes.
  '/api/j2/notes/by-trade-ref?tradeRef=1&tradeRefType=position': {
    notes: [{ id: 'n1', title: 'AAPL thesis' }],
  },
}
vi.mock('swr', () => ({
  default: (key) => ({ data: key ? swrData[key] ?? null : null }),
  useSWRConfig: () => ({ mutate: world.told }),
}))

const page = (sym, settings) => (
  <MemoryRouter initialEntries={[`/journal-2-0/position/${sym}`]}>
    <Routes>
      <Route element={<Outlet context={{ settings }} />}><Route path="/journal-2-0/position/:sym" element={<PositionDetailPage />} /></Route>
    </Routes>
  </MemoryRouter>
)
const renderPage = (sym = 'AAPL', settings = { tradingMode: 'both', accountSize: 11000 }) => render(page(sym, settings))

describe('combinePositions', () => {
  it('merges same-side rows into total shares + weighted avg cost', () => {
    const rows = combinePositions([
      { id: 1, side: 'Long', shares: 10, entryPrice: 100, entryDate: '2026-06-05' },
      { id: 2, side: 'Long', shares: 10, entryPrice: 200, entryDate: '2026-06-01' },
    ])
    expect(rows).toHaveLength(1)
    expect(rows[0].shares).toBe(20)
    expect(rows[0].entryPrice).toBe(150)
    expect(rows[0].entryDate).toBe('2026-06-01')
    expect(rows[0].lots.map((p) => p.id)).toEqual([1, 2])       // what the day made is added up from these
  })

  it('keeps long and short separate', () => {
    const rows = combinePositions([
      { id: 1, side: 'Long', shares: 10, entryPrice: 100, entryDate: '2026-06-01' },
      { id: 2, side: 'Short', shares: 5, entryPrice: 200, entryDate: '2026-06-01' },
    ])
    expect(rows).toHaveLength(2)
  })
})

/** Everything the page can do for the symbol is one menu. */
const research = (row) => {
  fireEvent.click(screen.getByRole('button', { name: 'Research' }))
  fireEvent.click(screen.getByRole('menuitem', { name: row }))
}
/** A folded part, opened: its name is the button. */
const unfold = (name) => {
  const head = screen.getByRole('button', { name })
  expect(head.getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(head)
  return head.closest('section')
}

describe('PositionDetailPage: the Research menu', () => {
  beforeEach(() => {
    navigateMock.mockClear()
    globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => ({}) }))
  })

  it('Full Research navigates to the canonical /research/:sym route, tagged with a return-context marker (Seam 12)', () => {
    renderPage()
    research('Full research')
    expect(navigateMock).toHaveBeenCalledWith('/research/AAPL?from=position%3AAAPL')
  })

  it('Ask AI navigates to the same route with ?section=ai, tagged with a return-context marker (Seam 12)', () => {
    renderPage()
    research('Ask the UCT Agent about AAPL')
    expect(navigateMock).toHaveBeenCalledWith('/research/AAPL?section=ai&from=position%3AAAPL')
  })

  it('Compare opens the ticker search at once; a pick navigates to the exact canonical compare route (uppercased), tagged with a return-context marker (Seam 12)', async () => {
    renderPage()
    research('Compare AAPL with…')
    const search = await screen.findByRole('button', { name: '+ Compare', hidden: true })
    expect(search).toHaveAttribute('data-sym', 'AAPL')      // the real current sym, not null (Identity Normalization Hardening V1)
    fireEvent.click(search)
    expect(navigateMock).toHaveBeenCalledWith('/research/AAPL/compare/MSFT?from=position%3AAAPL')
  })
})

const yourTrades = () => within(screen.getByTestId('your-trades'))

describe('PositionDetailPage: the space beside the page', () => {
  const at = (frame) => render(
    <MemoryRouter initialEntries={['/journal-2-0/position/AAPL']}>
      <Routes><Route element={frame}><Route path="/journal-2-0/position/:sym" element={<PositionDetailPage />} /></Route></Routes>
    </MemoryRouter>,
  ).container.firstChild
  it('is the frame\'s in the Journal, and its own where nothing stands around it', () => {
    expect(at(<Outlet context={{ settings: null }} />)).toHaveAttribute('data-framed')
    cleanup()
    expect(at(<Outlet />)).not.toHaveAttribute('data-framed')
  })
})

describe('PositionDetailPage: nothing stands on the candles', () => {
  const cover = async () => (await screen.findByTestId('chart', {}, { timeout: 8000 })).getAttribute('data-cover')
  afterEach(() => vi.restoreAllMocks())

  it('computer and tablet: no faded name, the rest stays', async () => {
    renderPage()
    expect(await cover()).toBe('hideWatermark')
  })

  it('phone: the averages, the scale buttons and the range buttons leave too', async () => {
    const real = window.matchMedia
    vi.spyOn(window, 'matchMedia').mockImplementation((q) => ({ ...real(q), matches: q === MQ.phone, addEventListener() {}, removeEventListener() {} }))
    renderPage()
    expect(await cover()).toBe('hideWatermark hideLegend hideScaleToggle noRange')
  })
})

describe('PositionDetailPage', () => {
  it('renders the head, the chart and every part of the page, the company folded', async () => {
    renderPage()
    expect(screen.getByRole('heading', { name: 'AAPL' })).toBeInTheDocument()
    expect(screen.getByText('Apple Inc.')).toBeInTheDocument()
    expect(screen.getByText('$110.00')).toBeInTheDocument()
    // ChartPane is a lazy chunk, heavier than bare StockChart was — under
    // full-suite parallel load the Suspense fallback can still be up when the
    // default 1000ms findBy timeout fires, so give it real headroom.
    expect(await screen.findByTestId('chart', {}, { timeout: 8000 })).toHaveTextContent('AAPL:D')
    expect(screen.getByRole('region', { name: 'Your position' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Your trades in AAPL' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'News' })).toBeInTheDocument()
    // Each folded part says its one fact, and is not built until it is opened.
    for (const [name, inside] of [['Stats $3.30T market cap', 'P/E ratio'], ['Earnings Q1 26: +9.1% against the estimate', 'Surprise'],
      ['Analyst ratings 67% of 30 say Buy', 'Hold 17%'], ['About Technology · Consumer Electronics', 'Apple designs consumer electronics.']]) {
      expect(screen.queryByText(inside)).toBeNull()
      expect(within(unfold(name)).getByText(inside)).toBeInTheDocument()
    }
  })

  it('your position shows the six figures from the open AAPL position only', () => {
    renderPage()
    const strip = within(screen.getByRole('region', { name: 'Your position' }))
    const at = (name) => strip.getByText(name).nextElementSibling.textContent
    expect(at('Unrealized P&L')).toBe('+$100.00 +10.00%')             // 10 × (110 − 100)
    expect(at('Shares')).toBe('10')
    expect(at('Average cost')).toBe('$100.00')
    expect(at('Value')).toBe('$1,100.00')                            // 10 × 110
    expect(at('% of account')).toBe('10.0% ')                        // 1100 / 11000
    expect(at('Today')).toMatch(/^\+\$/)
  })

  // It read a broker's number only: for an account kept by hand it said "not known" where the open book beside it said 25%.
  it('the share of the account is the open book’s own: marked on a default size, and of all accounts together when all are chosen', () => {
    const share = () => screen.getByText('% of account').nextElementSibling.textContent
    const { unmount } = renderPage('AAPL', { accountSize: 100000, accountSizeIsDefault: true })
    expect(share()).toBe('1.1% Default size')
    unmount()
    world.allAccounts = true
    renderPage()
    expect(share()).toBe('2.0% ')                                    // 1100 / (11000 + 44000)
  })

  it('your trades lists only this symbol: the open entry and the AAPL closed trade', () => {
    renderPage()
    expect(yourTrades().getByText('Open')).toBeInTheDocument()
    expect(yourTrades().getByText(/90\.00.*95\.00/)).toBeInTheDocument()
    expect(yourTrades().queryByText(/1\.00.*2\.00/)).toBeNull()      // MSFT trade filtered out
  })

  it('the analyst bar reflects RH bucketing, and UCT\u2019s own rating is with it', () => {
    renderPage()
    const part = within(unfold(/^Analyst ratings/))
    expect(part.getByText(/67% of 30 analysts rate it Buy/)).toBeInTheDocument()
    expect(part.getByText(/UCT Rating 92/)).toBeInTheDocument()
  })
})

describe('PositionDetailPage: one price on the whole page', () => {
  // Monday, 21:00 in New York. The stock closed at 102 after 100 and stands at 103.50; the broker was read at 17:10.
  const READ = { id: 'a1', balanceSource: 'broker', brokerTotalEquity: 11000, brokerBalanceSyncedAt: '2026-12-28T22:10:00Z' }
  const HELD = { ...AAPL, entryPrice: 90, source: 'broker', brokerPrice: 102, brokerPriceSession: '2026-12-28' }
  beforeEach(() => {
    vi.setSystemTime(new Date('2026-12-29T02:00:00Z'))
    Object.assign(world, { positions: [HELD], chosen: { account: READ }, prices: { AAPL: { price: 102, prev_close: 100, change_pct: 2, ext_price: 103.5, ext_session: 'post_market' } } })
  })
  const head = () => { renderPage(); return /\$([\d.]+)([+-][\d.]+%) today/.exec(document.querySelector('header').textContent).slice(1).join(' ') }
  it.each([
    ['its account was read after the close: the broker’s', {}, '102.00 +2.00%'],
    ['all accounts are chosen, and each was read', { chosen: { account: null, accounts: [READ] } }, '102.00 +2.00%'],
    ['one of them was not', { chosen: { account: null, accounts: [READ, { ...READ, id: 'a2', brokerBalanceSyncedAt: '2026-12-28T17:00:00Z' }] } }, '103.50 +3.50%'],
    ['its holding is still the one of the reading before', { positions: [{ ...HELD, brokerPrice: 100, brokerPriceSession: '2026-12-24' }] }, '103.50 +3.50%'],
    ['nothing of it is held', { positions: [MSFT] }, '103.50 +3.50%'],
  ])('at night, %s', (_, more, says) => {
    Object.assign(world, more)
    expect(head()).toBe(says)
  })
})

describe('PositionDetailPage: a trade in the list opens its own page (Journal / Trade Lifecycle Convergence V1)', () => {
  it('the closed AAPL trade is a link to its real j2_trades.id page', () => {
    renderPage()
    expect(yourTrades().getByRole('link', { name: /90\.00.*95\.00/ })).toHaveAttribute('href', '/journal-2-0/trade/t1')
  })

  it('the open one is not a link: this page is where it leads', () => {
    renderPage()
    expect(yourTrades().getAllByRole('link')).toHaveLength(1)
    expect(yourTrades().getByText('Open').closest('a, button')).toBeNull()
  })
})

describe('PositionDetailPage — Attention (Attention Signal Propagation V1)', () => {
  beforeEach(() => {
    mockUseAttention.mockReset()
    mockUseAttention.mockReturnValue({ attention: {}, isLoading: false, error: null })
  })

  it('renders nothing when the symbol has no open position (attention map has no entry)', () => {
    // AAPL IS an open position in this file's fixtures, but the batch
    // endpoint scopes to currently-held symbols — an empty map here models
    // "not yet loaded" / "no entry for this symbol", and the page's existing
    // null-safe convention hides the section rather than rendering a
    // false-empty card.
    renderPage()
    expect(screen.queryByTestId('position-attention')).not.toBeInTheDocument()
  })

  it('renders the same fact vocabulary as PortfolioAttentionBanner when the batch endpoint has an entry for this symbol', () => {
    mockUseAttention.mockReturnValue({
      isLoading: false,
      error: null,
      attention: {
        AAPL: {
          status: 'ok',
          notable: true,
          facts: [
            { kind: 'price_move', label: 'Moving +5.2% today', as_of: '2026-09-05', source: 'live price', freshness: 'fresh' },
            { kind: 'rating', label: 'Raised to buy', as_of: '2026-09-04', source: 'fmp', freshness: 'stale' },
          ],
          context: { composite_rating: 92, rs_rank: 88 },
        },
      },
    })
    renderPage()
    const card = screen.getByTestId('position-attention')
    expect(card).toHaveTextContent('Moving +5.2% today')
    expect(card).toHaveTextContent('Sep 5')
    // Where it comes from, and its age only when a reader has to allow for it: "fresh" is how it should be.
    expect(card).toHaveTextContent('live price')
    expect(card).not.toHaveTextContent('fresh')
    expect(card).toHaveTextContent('Sep 4 · analyst ratings · out of date')
  })

  it('draws nothing for a held symbol with nothing to say, never a card that says so and never a made-up fact', () => {
    mockUseAttention.mockReturnValue({
      isLoading: false,
      error: null,
      attention: { AAPL: { status: 'ok', notable: false, facts: [], context: {} } },
    })
    renderPage()
    expect(screen.queryByTestId('position-attention')).not.toBeInTheDocument()
  })

  it('says it when only part of the check went through, rather than hiding it silently', () => {
    mockUseAttention.mockReturnValue({
      isLoading: false,
      error: null,
      attention: { AAPL: { status: 'partial', notable: false, facts: [], context: {} } },
    })
    renderPage()
    expect(screen.getByTestId('position-attention')).toHaveTextContent('Some of it could not be checked.')
  })

  // S8 / Attention Freshness Propagation V1 — a total fetch failure must NOT
  // collapse into the same "section hidden" state as "no open position": a
  // real outage previously read as reassuring silence, indistinguishable from
  // the symbol simply not being held.
  it('renders a distinct "could not check" state on a total fetch failure, never silence', () => {
    const retry = vi.fn()
    mockUseAttention.mockReturnValue({ attention: {}, isLoading: false, error: new Error('500'), retry })
    renderPage()
    expect(screen.getByTestId('position-attention-unavailable')).toBeInTheDocument()
    expect(screen.getByText("Couldn't load today's updates.")).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(retry).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('position-attention')).not.toBeInTheDocument()
  })

  it('reads a different symbol\'s attention entry on symbol change (no stale prior-symbol card)', () => {
    mockUseAttention.mockReturnValue({
      isLoading: false,
      error: null,
      attention: {
        AAPL: { status: 'ok', notable: true, facts: [{ kind: 'price_move', label: 'AAPL moved', as_of: '2026-09-05' }], context: {} },
        MSFT: { status: 'ok', notable: true, facts: [{ kind: 'price_move', label: 'MSFT moved', as_of: '2026-09-05' }], context: {} },
      },
    })
    renderPage('MSFT')
    const card = screen.getByTestId('position-attention')
    expect(card).toHaveTextContent('MSFT moved')
    expect(card).not.toHaveTextContent('AAPL moved')
  })
})

describe('idsBySide (P1-19 fix)', () => {
  it('groups raw ids by side for the given symbol only', () => {
    const map = idsBySide([
      { id: 1, symbol: 'AAPL', side: 'Long' },
      { id: 2, symbol: 'AAPL', side: 'Long' },
      { id: 3, symbol: 'AAPL', side: 'Short' },
      { id: 4, symbol: 'MSFT', side: 'Long' },
    ], 'AAPL')
    expect(map.get('Long')).toEqual([1, 2])
    expect(map.get('Short')).toEqual([3])
    expect(map.has('MSFT')).toBe(false)
  })

  it('never drops a second raw id on the same side (the exact regression this fixes)', () => {
    // Two separate "Add position" calls on the same symbol+side -- combinePositions
    // would merge these into one display block and keep only id 1, which is
    // exactly why the linked-notes lookup must read this, not that merged model.
    const map = idsBySide([
      { id: 1, symbol: 'AAPL', side: 'Long' },
      { id: 2, symbol: 'AAPL', side: 'Long' },
    ], 'AAPL')
    expect(map.get('Long')).toHaveLength(2)
  })

  it('is empty for a symbol with no positions', () => {
    const map = idsBySide([{ id: 1, symbol: 'MSFT', side: 'Long' }], 'AAPL')
    expect(map.size).toBe(0)
  })

  it('ignores rows with no id', () => {
    const map = idsBySide([{ id: null, symbol: 'AAPL', side: 'Long' }], 'AAPL')
    expect(map.size).toBe(0)
  })
})

describe('PositionDetailPage — linked notes on the open position (P1-19 fix)', () => {
  it('shows the existing LinkedNotesPanel, reused verbatim, keyed to the raw position id', async () => {
    renderPage()
    const panel = await screen.findByTestId('linked-notes-panel')
    expect(panel).toHaveTextContent('AAPL thesis')
  })

  it('renders nothing extra for a symbol with no linked notes (no forced empty state)', () => {
    // MSFT's fixture position id is 7; no swrData entry exists for that
    // tradeRef, so LinkedNotesPanel's own "notes.length === 0 -> null"
    // behavior (already covered by LinkedNotesPanel.test.jsx) applies here too.
    renderPage('MSFT')
    expect(screen.queryByTestId('linked-notes-panel')).not.toBeInTheDocument()
  })
})

// 2026-12-28: this page showed a holding and could do nothing with it; on a phone it is the page a row leads to.
describe('PositionDetailPage: what is open can be changed, closed and deleted here', () => {
  const rowsOf = (name) => [...screen.getByTestId(name).querySelectorAll('li')]
  const choices = () => screen.getAllByRole('menuitem').map((m) => m.textContent)
  const inHead = () => within(document.querySelector('header'))

  it('one thing open: from the head of the page', () => {
    renderPage()
    expect(inHead().getByRole('button', { name: 'Close position' })).toBeInTheDocument()
    fireEvent.click(inHead().getByRole('button', { name: 'Options for AAPL' }))
    expect(choices()).toEqual(['Edit', 'Close position', 'Delete'])      // not "Open the position": it is open
  })
  it('closing it sends the price and says what it made, after fees like the form and the log', async () => {
    const sent = []
    globalThis.fetch = vi.fn(async (url, opts) => { if (opts?.method) sent.push([opts.method, String(url), JSON.parse(opts.body)]); return { ok: true, status: 200, json: async () => ({ trade: { pnlDollar: 100, pnlDollarNet: 97.5 } }) } })
    renderPage()
    fireEvent.click(inHead().getByRole('button', { name: 'Close position' }))
    const form = await screen.findByRole('dialog')
    fireEvent.click(within(form).getByRole('button', { name: 'Close position' }))      // the price now stands in it
    expect(await screen.findByText('Closed 10 AAPL at $110.00: +$97.50')).toBeInTheDocument()
    expect(sent[0].slice(0, 2)).toEqual(['POST', '/api/j2/positions/1/close'])
    expect(sent[0][2]).toMatchObject({ shares: 10, exitPrice: 110 })
    expect(world.refresh).toHaveBeenCalled()
    expect(world.told).toHaveBeenCalled()      // every other view of the book follows
  })
  it('bought in two goes: two rows, each with its own menu, and nothing in the head that would have to guess which', () => {
    world.positions = [AAPL, { ...AAPL, id: 2, shares: 5, entryPrice: 104, entryDate: '2026-06-08' }]
    renderPage()
    expect(inHead().queryByRole('button', { name: /close|options for/i })).toBeNull()
    expect(rowsOf('your-trades').slice(0, 2).map((li) => li.textContent.replace(/\s+/g, ' '))).toEqual(['Long 10 · $100.00Jun 1Open', 'Long 5 · $104.00Jun 8Open'])
    fireEvent.click(screen.getByRole('button', { name: 'Options for Long AAPL from Jun 8' }))
    expect(choices()).toEqual(['Edit', 'Close position', 'Delete'])
  })
  it('deleting the only one: the keyboard goes to the name of the page', async () => {
    globalThis.fetch = vi.fn(async (url, opts) => { if (opts?.method === 'DELETE') world.positions = [MSFT]; return { ok: true, status: 200, json: async () => ({}) } })
    const user = userEvent.setup()
    const { rerender } = renderPage()
    world.refresh = vi.fn(async () => {})
    await user.click(inHead().getByRole('button', { name: 'Options for AAPL' }))
    await user.click(screen.getByRole('menuitem', { name: 'Delete' }))
    await user.click(within(await screen.findByRole('dialog', { name: 'Delete AAPL?' })).getByRole('button', { name: 'Delete position' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    rerender(page('AAPL', { tradingMode: 'both' }))
    await act(async () => { await new Promise((r) => setTimeout(r, 30)) })
    expect(inHead().queryByRole('button', { name: 'Close position' })).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: 'AAPL' }))
  })

  it('an option on it stands on the page, and is closed from it', () => {
    world.positions = [MSFT]
    world.strategies = [CALL]
    renderPage()
    expect(screen.getByRole('heading', { name: 'Your options in AAPL' })).toBeInTheDocument()
    fireEvent.click(inHead().getByRole('button', { name: 'Close strategy' }))
    expect(screen.getByRole('dialog')).toHaveTextContent('Close strategy')
  })
  it('shares and an option: neither is in the head, each has its own menu', () => {
    world.strategies = [CALL]
    renderPage()
    expect(inHead().queryByRole('button', { name: /close|options for/i })).toBeNull()
    expect(within(screen.getByTestId('your-options')).getByRole('button', { name: /^Options for AAPL/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Options for Long AAPL from Jun 1' })).toBeInTheDocument()
  })
  it.each(['BRK-B', 'BRK.B'])('shares and an option of one share class stand on one page, opened as %s', (address) => {
    world.positions = [{ ...AAPL, symbol: 'BRK-B' }, MSFT]
    world.strategies = [{ ...CALL, underlying: 'BRK.B' }, { ...CALL, id: 'o2', underlying: 'BRK.A' }]
    renderPage(address)
    const options = within(screen.getByTestId('your-options'))
    expect(options.getAllByRole('button', { name: /^Options for / })).toHaveLength(1)
    expect(options.queryByText(/BRK\.A/)).toBeNull()
    expect(screen.getByRole('button', { name: `Options for Long ${address} from Jun 1` })).toBeInTheDocument()
  })
  // The list asked for options that were closed by hand; one that ran out worthless was nowhere on this page.
  it('options that are over are among your trades, however they ended, and open in their window', () => {
    world.strategies = [ended('e1', 'expired'), ended('e2', 'closed', { underlying: 'NVDA' })]
    renderPage()
    const row = yourTrades().getByRole('button', { name: /^Long AAPL/ })
    expect(row).toHaveTextContent('Jun 1 – Jun 20')
    fireEvent.click(row)
    expect(screen.getByRole('dialog', { name: 'option trade' })).toHaveTextContent('AAPL')
    expect(yourTrades().queryByText(/NVDA/)).toBeNull()
  })
  it('a member who trades shares only sees none of it', () => {
    world.strategies = [CALL, ended('e1', 'expired')]
    renderPage('AAPL', { tradingMode: 'shares' })
    expect(screen.queryByTestId('your-options')).toBeNull()
    expect(yourTrades().queryByRole('button', { name: /^(Long|Short) AAPL/ })).toBeNull()
    expect(inHead().getByRole('button', { name: 'Close position' })).toBeInTheDocument()
  })
})

// The page left the section out, which reads as a stock that was never held or traded.
describe('a read that failed', () => {
  it.each([
    [['positions'], "Couldn't load your positions."],
    [['open'], "Couldn't load your positions."],
    [['trades'], "Couldn't load your past trades."],
    [['positions', 'ended'], "Couldn't load your positions and your past trades."],
  ])('%j: said at the top, and Try again asks again', async (lost, words) => {
    world.lost = lost
    renderPage()
    const notice = screen.getByText(words).closest('[data-load-failed]')
    fireEvent.click(within(notice).getByRole('button', { name: 'Try again' }))
    expect(lost.includes('trades') ? world.refreshTrades : world.refresh).toHaveBeenCalled()
    expect(await within(notice).findByRole('button', { name: 'Try again' })).toBeEnabled()
  })
  it('nothing is said when everything was read', () => {
    renderPage()
    expect(document.querySelector('[data-load-failed]')).toBeNull()
  })
})
