import { cleanup, render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Outlet, Routes, Route, Link, useLocation } from 'react-router-dom'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import TradeDetailPage from './TradeDetailPage'
import { MQ } from '../../../../styles/breakpoints'
import { optionHref } from '../../lib/tradeLinks'
import { latchNotebookFlags, __resetNotebookFlags } from '../../lib/offline/notebookFlags'
import { applyPrivacy } from '../../../../lib/privacyMode'
import { preloadLazyChunks } from '../../../../testing/lazyChunks'

// ⛔ The lazily loaded code these tests wait on is loaded first, with its own allowance (src/testing/lazyChunks.js):
// a first wait that raced a cold module load went red on saturated CI runners, for no fault of the feature.
preloadLazyChunks('tradeChartPane')

const navigateSpy = vi.fn()

// Mutable per-feature flag state for the tradePng action-group tests. `vi.hoisted`
// so the factory below can close over it before the module is imported.
const { mockFlags, renderTradeCardPngMock, downloadBlobMock, copyBlobMock, sendCaptureMock } =
  vi.hoisted(() => ({
    mockFlags: { tradePng: true, adherence: true },
    renderTradeCardPngMock: vi.fn(),
    downloadBlobMock: vi.fn(),
    copyBlobMock: vi.fn(),
    sendCaptureMock: vi.fn(() => Promise.resolve('NVDA sent to “Tuesday”')),
  }))

vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, useNavigate: () => navigateSpy }
})

// tradePng feature flag — default ON, flipped per-test via mockFlags.
vi.mock('../../featureFlags', () => ({
  useFeatureFlag: (name) => mockFlags[name] !== false,
}))
// The card renderer + the reused chartScreenshot download/copy helpers.
vi.mock('../../lib/tradeCardPng', () => ({
  renderTradeCardPng: (...a) => renderTradeCardPngMock(...a),
}))
vi.mock('../../../../components/chart/chartScreenshot', () => ({
  downloadBlob: (...a) => downloadBlobMock(...a),
  copyBlobToClipboard: (...a) => copyBlobMock(...a),
}))
vi.mock('../../lib/sendToJournal', () => ({
  sendCaptureToJournal: (...a) => sendCaptureMock(...a),
}))

const FAKE_BLOB = new Blob(['png'], { type: 'image/png' })

// The page's head: Replay, Research and the "…" menu (what a member does with a trade).
const more = () => fireEvent.click(screen.getByRole('button', { name: 'More for this trade' }))
const research = () => fireEvent.click(screen.getByRole('button', { name: 'Research' }))
const row = (name) => screen.getByRole('menuitem', { name })
/** The value under a name in the result strip. */
const figure = (name) => within(screen.getByTestId('trade-outcome-grid')).getByText(name).nextElementSibling

// The page now mounts ChartPane (the same chart /charts renders) instead of a
// bare StockChart. ChartPane is lazy + imports the very same StockChart module,
// so stubbing it here still covers the pane's inner chart — the sym/tf the
// pane forwards through stockChartProps land on this stub unchanged.
// `data-markers` = the arrows the page hands the chart ("TEXT@time", in order), for the date-only rails below.
vi.mock('../../../../components/StockChart', () => ({
  default: ({ sym, tf, markers, ...rest }) => (
    <div data-testid="chart" data-markers={(markers || []).map((m) => `${m.text}@${m.time}`).join('|')}
      data-cover={['hideWatermark', 'hideLegend', 'hideScaleToggle'].filter((k) => rest[k]).concat(rest.showRangeSelector === false ? 'noRange' : []).concat(rest.priceScaleTopMargin > 0.35 ? 'topRoom' : []).join(' ')}>{sym}:{tf}</div>
  ),
}))
vi.mock('../TradeReviewCard', () => ({ default: () => <div data-testid="review" /> }))
// Wave 13 lane 13A: the plan-grade card is its own lazy chunk with its own rails
// (PlanGradeCard.test.jsx); stubbed here so its graph is never loaded by this page's tests.
vi.mock('./PlanGradeCard', () => ({ default: () => <div data-testid="plan-grade-stub" /> }))
// The canonical SymbolSearch component has its own dedicated coverage
// elsewhere; stub it here exactly as TickerPopup.test.jsx does so the Compare
// action can be exercised without its real dropdown/fetch machinery. The
// stub deliberately hands back a LOWERCASE comparator so these tests pin the
// page's own uppercasing, not SymbolSearch's. (Compare opens it at once: CompareSymbolSearch hands it `openAtOnce`.)
vi.mock('../../../../components/chart/SymbolSearch', () => ({
  default: ({ sym, onSymbolChange, displayLabel }) => (
    <button data-sym={sym == null ? '' : String(sym)} onClick={() => onSymbolChange('amd')}>{displayLabel || sym || 'search'}</button>
  ),
}))
vi.mock('../../hooks/useTradeReview', () => ({
  default: () => ({
    review: null, isLoading: false, generate: vi.fn(), regenerate: vi.fn(),
    feedback: vi.fn(), forget: vi.fn(), reset: vi.fn(), error: null,
  }),
}))
// ChartPane also calls useFlagged() (Shift+F flag toast).
//
// ⚰️ THIS COMMENT SAID useFlagged "reads useAuth()", AND THAT IS THE WHOLE BUG.
// It reads `useContext(AuthContext)` — the CONTEXT OBJECT, not the hook — so the
// mock stubbed the wrong export and vitest refused the module by name:
// `No "AuthContext" export is defined on the ".../context/AuthContext" mock`.
// The component then rendered NOTHING and all 24 cases failed identically on
// `[data-testid="chart"]`, which reads as a chart problem and is an auth-mock one.
//
// ⭐ A REAL CONTEXT, NOT A STUB OBJECT, so `useContext` returns a value rather
// than `undefined`: `{ Provider }` alone would leave `ctx?.user` undefined while
// `useAuth()` says `{ user: null }`, i.e. two mocks disagreeing about whether
// anyone is logged in. One default, and both readers agree on logged-out.
vi.mock('../../../../context/AuthContext', async () => {
  const { createContext } = await import('react')
  return {
    useIsPaid: () => false,
    useAuth: () => ({ user: null }),
    AuthContext: createContext({ user: null }),
  }
})
const chosen = vi.hoisted(() => ({ id: 'a1' }))
vi.mock('../../hooks/useJ2SelectedAccount', () => ({
  default: () => ({ accountId: chosen.id, account: null, accounts: [] }),
}))
const lists = vi.hoisted(() => ({ mistakeTags: ['FOMO'], emotionTags: ['calm'] }))
vi.mock('../../hooks/useJ2Settings', () => ({
  default: () => ({ settings: { setups: ['VCP', 'HTF'], ...lists } }),
}))
vi.mock('../../hooks/useJ2Trades', () => ({
  default: () => ({
    trades: [
      { id: 't1', symbol: 'NVDA', side: 'Long', setup: 'VCP', entryDate: '2026-05-01' },
      { id: 't2', symbol: 'AMD', side: 'Long', setup: 'HTF', entryDate: '2026-04-20' },
    ],
    isLoading: false, error: null,
  }),
}))

const T1 = {
  id: 't1', symbol: 'NVDA', side: 'Long', shares: 100,
  entryPrice: 50, exitPrice: 56, originalStop: 50, rMultiple: null,
  pnlDollar: 600, pnlDollarNet: 588, pnlPercent: 0.12, holdDays: 3,
  result: 'Win', setup: 'VCP', entryDate: '2026-05-01', exitDate: '2026-05-04',
  notes: '', source: null, mistakeTags: [], emotionTags: [],
  // Wave 3 regression rail: `tradeRef` here is the SEPARATE stable broker/
  // annotation-reference (trade_refs.py, id:/ext: prefixed) — deliberately
  // NOT what Notebook capture should send. If a future edit "simplifies"
  // CaptureMenu's prop back to `trade.tradeRef`, this value's mismatch with
  // the bare `id` below is what makes the capture assertion fail.
  tradeRef: 'id:some-stable-reference',
}

const swrData = {
  // No `excursion` key → not worked out yet.
  '/api/j2/trades/t1': { trade: T1, tradeRef: 'ref1', brokerActivities: [] },
  // Real excursion → the two figures, and the best and worst price on the chart.
  '/api/j2/trades/treal': {
    trade: { ...T1, id: 'treal', symbol: 'REAL' },
    brokerActivities: [],
    excursion: {
      symbol: 'REAL', mfePrice: 62, maePrice: 48, mfeR: 3, maeR: -1,
      exitEfficiency: 0.667, missedR: 1, trueR: 2.5, barResolution: '5', dataQuality: 'intraday_5m',
    },
  },
  // Insufficient tier → no bars to read them from.
  '/api/j2/trades/tinsuff': {
    trade: { ...T1, id: 'tinsuff', symbol: 'INSF' },
    brokerActivities: [],
    excursion: {
      symbol: 'INSF', mfePrice: null, maePrice: null, exitEfficiency: null,
      barResolution: null, dataQuality: 'insufficient',
    },
  },
  // Options: only the stock's own price is known.
  '/api/j2/trades/tunder': {
    trade: { ...T1, id: 'tunder', symbol: 'UNDR' },
    brokerActivities: [],
    excursion: {
      symbol: 'UNDR', mfePrice: 110, maePrice: 90, exitEfficiency: null,
      barResolution: '5', dataQuality: 'underlying',
    },
  },
  // Saved with a date and no time: the server stores exactly midnight UTC (trades.py), so the stamp has a 'T'.
  '/api/j2/trades/tstored': {
    trade: { ...T1, id: 'tstored', entryDate: '2026-05-01T00:00:00+00:00', exitDate: '2026-05-04T00:00:00+00:00' },
    brokerActivities: [],
  },
  // Saved with execution times: 10:31 and 14:02 New York (UTC-4).
  '/api/j2/trades/ttimed': {
    trade: { ...T1, id: 'ttimed', entryDate: '2026-05-01T14:31:00+00:00', exitDate: '2026-05-04T18:02:00+00:00' },
    brokerActivities: [],
  },
  '/api/j2/trades/missing': null,
  // Of another account than the one chosen above, with a list of its own.
  '/api/j2/trades/tira': { trade: { ...T1, id: 'tira', accountId: 'a2' }, brokerActivities: [] },
  '/api/j2/accounts/a2/settings': { setups: ['Flag'], mistakeTags: [], emotionTags: [], setupRules: { VCP: [{ id: 'r9', label: 'Held the 21 EMA' }] } },
  // Of an account that is gone, and of one whose lists are still being read.
  '/api/j2/trades/tgone': { trade: { ...T1, id: 'tgone', accountId: 'a3' }, brokerActivities: [] },
  '/api/j2/trades/tslow': { trade: { ...T1, id: 'tslow', accountId: 'a4' }, brokerActivities: [] },
}

// SWR's own refresh for the whole app: what lib/invalidateJournal.js is handed.
const everywhere = vi.fn()

// TERM-033: keys whose read FAILED (the fetcher throws; SWR reports `error`).
const swrErrors = {
  '/api/j2/trades/broken': Object.assign(new Error('Request failed (500)'), { status: 500 }),
  '/api/j2/trades/gone': Object.assign(new Error('Request failed (404)'), { status: 404 }),
  '/api/j2/accounts/a3/settings': Object.assign(new Error('Request failed (404)'), { status: 404 }),
}

vi.mock('swr', () => ({
  default: (key) => ({
    data: key ? (swrData[key] ?? null) : null,
    error: key ? swrErrors[key] : undefined,
    isLoading: false,
    mutate: vi.fn(),
  }),
  useSWRConfig: () => ({ mutate: everywhere }),
}))

beforeEach(() => {
  navigateSpy.mockClear()
  everywhere.mockClear()
  globalThis.fetch = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }))
  mockFlags.tradePng = true
  mockFlags.adherence = true
  renderTradeCardPngMock.mockReset().mockResolvedValue(FAKE_BLOB)
  downloadBlobMock.mockReset()
  copyBlobMock.mockReset().mockResolvedValue(true)
  sendCaptureMock.mockClear()
})

function renderPage(id = 't1') {
  return render(
    <MemoryRouter initialEntries={[`/journal-2-0/trade/${id}`]}>
      <Routes>
        <Route path="/journal-2-0/trade/:id" element={<TradeDetailPage />} />
      </Routes>
    </MemoryRouter>,
  )
}

describe('TradeDetailPage', () => {
  it('renders the outcome header from the fixture trade', async () => {
    renderPage()
    expect(screen.getByRole('heading', { name: 'NVDA' })).toBeInTheDocument()
    expect(screen.getByText('Long')).toBeInTheDocument()
    expect(screen.getByText('Win')).toBeInTheDocument()
    expect(screen.getByText('+$588.00')).toBeInTheDocument()   // pnlDollarNet, not gross
    expect(screen.getByText('+12.00%')).toBeInTheDocument()    // fraction convention
    expect(screen.getByText('3 days')).toBeInTheDocument()
    // ChartPane is a lazy chunk, heavier than bare StockChart was — under
    // full-suite parallel load the Suspense fallback can still be up when the
    // default 1000ms findBy timeout fires, so give it real headroom.
    expect(await screen.findByTestId('chart', {}, { timeout: 8000 })).toHaveTextContent('NVDA:D')
  })

  // A row of closed trades names an option trade "opt:<id>", and Compass can write that down as the address of a trade.
  it('the address of an option trade opens its window, never "not found"', () => {
    const Where = () => { const at = useLocation(); return <output>{at.pathname + at.search}</output> }
    render(
      <MemoryRouter initialEntries={['/journal-2-0/trade/opt%3Ao-7']}>
        <Routes>
          <Route path="/journal-2-0/trade/:id" element={<TradeDetailPage />} />
          <Route path="*" element={<Where />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(screen.getByRole('status').textContent).toBe(optionHref('o-7'))
  })

  it('no stop logged: a dash that says why, and the way to add one', () => {
    renderPage()
    expect(figure('R-multiple')).toHaveTextContent('No stop was logged, so there is no risk to measure by.')
    expect(within(figure('R-multiple')).getByText('—')).toHaveAttribute('title', 'No stop was logged, so there is no risk to measure by.')
    expect(screen.getByRole('button', { name: '+ Add stop' })).toBeInTheDocument()
  })

  it('the setups and tags on offer are those of the trade\'s own account (2027-01-02)', () => {
    const offered = (id) => {
      cleanup()
      renderPage(id)
      fireEvent.click(screen.getByRole('button', { name: /^Setup/ }))
      return screen.getAllByRole('option').map((o) => o.textContent.replace('✓', ''))
    }
    expect(offered('tira')).toEqual(['No setup', 'VCP', 'Flag'])      // VCP is the one it has
    expect(screen.getByText(/You have no mistake or feeling tags yet/)).toBeInTheDocument()
    expect(offered('t1')).toEqual(['No setup', 'VCP', 'HTF'])
  })

  const card = () => screen.getByRole('heading', { name: 'Notes and tags' }).closest('section')
  it('its own account cannot be read, or is gone: the lists of the one chosen, never "No tags yet"', () => {
    renderPage('tgone')
    expect(within(card()).getByRole('button', { name: 'FOMO' })).toBeInTheDocument()
    expect(card()).not.toHaveTextContent(/No tags yet|no mistake or feeling tags/)
  })
  it('while the lists of its own account are being read, nothing is said of tags', () => {
    renderPage('tslow')
    expect(card()).not.toHaveTextContent(/No tags yet|no mistake or feeling tags/)
    expect(within(card()).queryByRole('button', { name: 'FOMO' })).toBeNull()
  })
  it('without tags of its own it says where they are added: the settings that open are those of the account chosen', () => {
    const openSettings = vi.fn(), was = { ...lists }
    const says = (id, account) => {
      chosen.id = account
      if (account === 'a2') Object.assign(lists, { mistakeTags: [], emotionTags: [] })      // the account chosen is its own
      try {
        render(
          <MemoryRouter initialEntries={[`/journal-2-0/trade/${id}`]}>
            <Routes><Route element={<Outlet context={{ openSettings }} />}><Route path="/journal-2-0/trade/:id" element={<TradeDetailPage />} /></Route></Routes>
          </MemoryRouter>,
        )
        return [screen.getByText(/You have no mistake or feeling tags yet/).textContent, Boolean(screen.queryByRole('button', { name: 'Add some' }))]
      } finally { cleanup(); chosen.id = 'a1'; Object.assign(lists, was) }
    }
    expect(says('tira', 'a1')).toEqual(['You have no mistake or feeling tags yet. Switch to this trade’s account to add some.', false])
    expect(says('tira', 'a2')[1]).toBe(true)
    expect(says('tira', null)[1]).toBe(true)
  })
  it('its checklist is that of its own account, whichever is chosen', () => {
    for (const account of ['a1', 'a2']) {
      chosen.id = account
      if (account === 'a2') Object.assign(lists, { setupRules: swrData['/api/j2/accounts/a2/settings'].setupRules })
      try { renderPage('tira'); expect(within(card()).getByRole('checkbox', { name: 'Held the 21 EMA' })).toBeInTheDocument() } finally { cleanup(); chosen.id = 'a1'; delete lists.setupRules }
    }
  })

  it.each([
    ['no emotions, but mistakes', { emotionTags: [] }, 'No tags yet. Add some'],
    ['neither', { emotionTags: [], mistakeTags: [] }, 'You have no mistake or feeling tags yet. Add some'],
  ])('a member\'s empty list of tags leads to where they are added: %s', (_, empty, words) => {
    const was = { ...lists }, openSettings = vi.fn()
    Object.assign(lists, empty)
    try {
      render(
        <MemoryRouter initialEntries={['/journal-2-0/trade/t1']}>
          <Routes><Route element={<Outlet context={{ openSettings }} />}><Route path="/journal-2-0/trade/:id" element={<TradeDetailPage />} /></Route></Routes>
        </MemoryRouter>,
      )
      const add = screen.getByRole('button', { name: 'Add some' })
      expect(add.parentElement.textContent).toBe(words)
      fireEvent.click(add)
      expect(openSettings).toHaveBeenCalledTimes(1)
    } finally { Object.assign(lists, was) }
  })

  // The two figures read off the price bars: a number, or a dash with its reason. Never "Pending", "N/A" or a made-up number.
  it.each([
    ['not worked out yet', 't1', '—', /Worked out overnight/, '—', /Worked out overnight/],
    ['worked out', 'treal', '67%', null, '+2.50R', null],
    ['no price bars', 'tinsuff', '—', /There are no price bars/, '—', /There are no price bars/],
    ['an option, and the price never went against it', 'tunder', '—', /Not worked out for options/, '—', /never moved against you/],
  ])('exit efficiency and true R, %s', (_, id, efficiency, whyE, trueR, whyR) => {
    renderPage(id)
    for (const [name, says, why] of [['Exit efficiency', efficiency, whyE], ['True R', trueR, whyR]]) {
      const value = figure(name)
      expect(value.textContent.startsWith(says)).toBe(true)
      if (why) expect(within(value).getByText('—').title).toMatch(why)
      else expect(value.textContent).toBe(says)
      // what a number means is on the number
      expect(Boolean(value.parentElement.title)).toBe(!why)
    }
    expect(screen.queryByText(/Pending|N\/A|bar-approx|underlying-based/)).toBeNull()
  })

  it('keeps the executions folded until they are asked for', () => {
    renderPage()
    const door = screen.getByRole('button', { name: 'Executions' })
    expect(door).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('table')).toBeNull()
    fireEvent.click(door)
    expect(door).toHaveAttribute('aria-expanded', 'true')
    expect(within(screen.getByRole('table')).getByText('Entry')).toBeVisible()
  })

  it('ArrowRight navigates to the next trade in the filtered set, in the log\'s order', () => {
    renderPage()
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(navigateSpy.mock.calls.map(([to]) => to)).toEqual(['/journal-2-0/trade/t2'])
  })

  it('renders the missing state for an unknown / option id', () => {
    renderPage('missing')
    expect(screen.getByText(/isn’t available/)).toBeInTheDocument()
  })

  it('TERM-033: a failed read says it failed, never "may have been deleted"', () => {
    renderPage('broken')
    expect(screen.getByRole('status').textContent).toMatch(/Couldn't load this trade/)
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
    expect(screen.queryByText(/isn’t available/)).toBeNull()
  })

  it('TERM-033 control: a 404 is still the honest "isn’t available"', () => {
    renderPage('gone')
    expect(screen.getByText(/isn’t available/)).toBeInTheDocument()
    expect(screen.queryByText(/could not be loaded/)).toBeNull()
  })
})

describe('the space beside the page', () => {
  const at = (frame, id) => render(
    <MemoryRouter initialEntries={[`/journal-2-0/trade/${id}`]}>
      <Routes><Route element={frame}><Route path="/journal-2-0/trade/:id" element={<TradeDetailPage />} /></Route></Routes>
    </MemoryRouter>,
  ).container.firstChild
  it.each(['t1', 'missing'])('is the frame\'s in the Journal, and its own where nothing stands around it: %s', (id) => {
    expect(at(<Outlet context={{ openSettings: vi.fn() }} />, id)).toHaveAttribute('data-framed')
    cleanup()
    expect(at(<Outlet />, id)).not.toHaveAttribute('data-framed')
  })
})

// How many shares it was, next to a price, is what the trade was worth: the log and the open book mask it as well.
describe('TradeDetailPage — the number of shares while figures are hidden', () => {
  afterEach(() => { cleanup(); applyPrivacy(document.documentElement, false) })
  const counts = () => { fireEvent.click(screen.getByRole('button', { name: 'Executions' })); return screen.getAllByRole('row').slice(1).map((r) => r.children[1]) }

  it.each([
    ['the trade\'s own two fills', []],
    ['what the broker reported', [{ id: 'b1', activityType: 'BUY', units: 100, price: 50, occurredAt: '2026-05-01' }]],
  ])('in the executions, it is under the mask: %s', (_, brokerActivities) => {
    const was = swrData['/api/j2/trades/t1']
    swrData['/api/j2/trades/t1'] = { ...was, brokerActivities }
    try {
      renderPage()
      const cells = counts()
      expect(cells.length).toBeGreaterThan(0)
      for (const cell of cells) expect(cell.querySelector('[data-private]').textContent).toBe('100')
    } finally { swrData['/api/j2/trades/t1'] = was }
  })

  it('the arrow on the chart, which no mask reaches, does not say it', async () => {
    applyPrivacy(document.documentElement, true)
    renderPage('tstored')
    expect(await screen.findByTestId('chart', {}, { timeout: 8000 })).toHaveAttribute('data-markers', 'BUY@2026-05-01|SELL Win@2026-05-04')
  })
})

// What the page takes off its chart: the big faded name at every size, and on a phone also the averages, the scale
// buttons and the range buttons, which stood on top of the arrows (2026-12-24, 390px).
describe('TradeDetailPage — nothing stands on the arrows', () => {
  const cover = async () => (await screen.findByTestId('chart', {}, { timeout: 8000 })).getAttribute('data-cover')
  afterEach(() => vi.restoreAllMocks())

  it('computer and tablet: no faded name, the rest stays, with room over the candles for the arrows\' words', async () => {
    renderPage()
    expect(await cover()).toBe('hideWatermark topRoom')
  })

  it('phone: the averages, the scale buttons and the range buttons leave too', async () => {
    const real = window.matchMedia
    vi.spyOn(window, 'matchMedia').mockImplementation((q) => ({ ...real(q), matches: q === MQ.phone, addEventListener() {}, removeEventListener() {} }))
    renderPage()
    expect(await cover()).toBe('hideWatermark hideLegend hideScaleToggle noRange')
  })
})

// A trade saved with a date and no time: its arrows belong to its own dates on the daily chart and to no bar of
// an intraday chart, and there the chart says why. The caption used to test the stamp for a missing 'T', which a
// SAVED stamp always has, so it never showed; and the arrow was drawn on the first intraday bar of the entry day.
// On a daily chart nothing is missing, so nothing is said.
describe('TradeDetailPage — a trade logged with a date and no time', () => {
  const CAPTION = 'This trade was logged without times, so its arrows show on the daily and weekly charts.'
  const chart = () => screen.findByTestId('chart', {}, { timeout: 8000 })

  it('daily chart: the arrows sit on the trade\'s own dates, and there is nothing to explain', async () => {
    renderPage('tstored')
    expect(await chart()).toHaveAttribute('data-markers', 'BUY 100@2026-05-01|SELL Win@2026-05-04')
    expect(screen.queryByText(CAPTION)).toBeNull()
  })

  it('intraday chart: no arrow is drawn, and the page says why', async () => {
    renderPage('tstored')
    await chart()
    fireEvent.click(screen.getByRole('button', { name: '5m' }))
    await waitFor(() => expect(screen.getByTestId('chart')).toHaveTextContent('NVDA:5'))
    expect(screen.getByTestId('chart')).toHaveAttribute('data-markers', '')
    expect(screen.getByText(CAPTION)).toBeInTheDocument()
  })

  it('NON-VACUITY: a trade with execution times keeps its intraday arrows and shows no caption', async () => {
    renderPage('ttimed')
    await chart()
    expect(screen.queryByText(CAPTION)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '5m' }))
    await waitFor(() => expect(screen.getByTestId('chart')).toHaveTextContent('NVDA:5'))
    expect(screen.getByTestId('chart')).toHaveAttribute(
      'data-markers',
      `BUY 100@${Date.UTC(2026, 4, 1, 10, 30) / 1000}|SELL Win@${Date.UTC(2026, 4, 4, 14, 0) / 1000}`,
    )
  })
})

describe('TradeDetailPage — Save to Notebook (Wave 1, P1-1: tradeRef)', () => {
  it('captures this trade\'s chart, framed to the holding window, tagged with tradeRef', async () => {
    renderPage()
    more()
    fireEvent.click(row('Save to Notebook'))
    fireEvent.click(await screen.findByText('Notebook inbox'))

    await waitFor(() => expect(sendCaptureMock).toHaveBeenCalledTimes(1))
    const [widgetId, capture, opts] = sendCaptureMock.mock.calls[0]
    expect(widgetId).toBe('chart')
    expect(capture.symbol).toBe('NVDA')
    expect(capture.tf).toBe('D')
    // Framed around the holding window (entryDate 2026-05-01 → exitDate
    // 2026-05-04), not "now" — a closed trade's chart should show the trade.
    expect(capture.from).toBeLessThan(Date.parse('2026-05-01') / 1000)
    expect(capture.to).toBeGreaterThan(Date.parse('2026-05-04') / 1000)
    expect(opts.target).toBe('inbox')
    // Wave 3 (Thesis-Trade Link) regression rail: Notebook capture must send
    // the AUTHORITATIVE DB ROW ID + explicit type -- never the SEPARATE
    // stable broker/annotation-reference (T1.tradeRef, deliberately a
    // different-looking value above). A future "simplification" back to
    // `trade.tradeRef` fails this assertion.
    expect(opts.tradeRef).toBe('t1')
    expect(opts.tradeRefType).toBe('equity_trade')
  })
})

describe('TradeDetailPage — Research (Full research / Ask the UCT Agent / Compare)', () => {
  it('is one button beside Replay, and holds the three', () => {
    renderPage()
    expect(screen.getByRole('button', { name: 'Replay' })).toBeInTheDocument()
    research()
    expect(screen.getAllByRole('menuitem')).toEqual([row('Full research'), row('Ask the UCT Agent about NVDA'), row('Compare NVDA with…')])
  })

  it('Full research navigates to the canonical /research/:sym route, tagged with a return-context marker (Seam 12), and closes the menu', () => {
    renderPage()
    research()
    fireEvent.click(row('Full research'))
    expect(navigateSpy).toHaveBeenCalledWith('/research/NVDA?from=trade%3At1')
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('Ask the UCT Agent navigates to the same route with ?section=ai, tagged with a return-context marker (Seam 12)', () => {
    renderPage()
    research()
    fireEvent.click(row('Ask the UCT Agent about NVDA'))
    expect(navigateSpy).toHaveBeenCalledWith('/research/NVDA?section=ai&from=trade%3At1')
  })

  it('Compare opens the ticker search with the real current sym (Identity Normalization Hardening V1), and a comparator navigates to the exact canonical compare route (uppercased), tagged with a return-context marker (Seam 12)', async () => {
    renderPage()
    research()
    fireEvent.click(row('Compare NVDA with…'))
    expect(screen.queryByRole('menu')).toBeNull()
    const search = await waitFor(() => { const el = document.querySelector('[data-sym="NVDA"]'); expect(el).not.toBeNull(); return el })
    fireEvent.click(search)
    expect(navigateSpy).toHaveBeenCalledWith('/research/NVDA/compare/AMD?from=trade%3At1')
  })
})

describe('TradeDetailPage — deleting the trade', () => {
  it('leaves the page the way it was opened, and the page of a trade that is gone is not kept for the Back button', async () => {
    renderPage()
    more()
    fireEvent.click(row('Delete trade'))
    fireEvent.click(await screen.findByRole('button', { name: 'Delete trade' }))
    await waitFor(() => expect(navigateSpy).toHaveBeenCalledWith('/journal?j2tab=journal', { replace: true }))
    expect(globalThis.fetch.mock.calls.filter(([, o]) => o?.method === 'DELETE').map(([u]) => u)).toEqual(['/api/j2/trades/t1'])
  })
})

describe('TradeDetailPage — the picture of a trade', () => {
  it('is not in the menu when the tradePng flag is off', () => {
    mockFlags.tradePng = false
    renderPage()
    more()
    expect(row('Save to Notebook')).toBeInTheDocument()      // the menu did open
    expect(screen.queryByRole('menuitem', { name: /picture/i })).toBeNull()
  })

  it('Save picture renders the card then downloads it', async () => {
    renderPage()
    more()
    fireEvent.click(row('Save picture'))
    await waitFor(() => expect(downloadBlobMock).toHaveBeenCalled())
    expect(renderTradeCardPngMock).toHaveBeenCalledWith(
      expect.objectContaining({ symbol: 'NVDA' }),
    )
    expect(downloadBlobMock).toHaveBeenCalledWith(FAKE_BLOB, 'NVDA-trade.png')
  })

  it('Copy picture renders the card, copies it to the clipboard, and the page says so', async () => {
    renderPage()
    more()
    fireEvent.click(row('Copy picture'))
    await waitFor(() => expect(copyBlobMock).toHaveBeenCalledWith(FAKE_BLOB))
    expect(await screen.findByText('Picture copied.')).toBeInTheDocument()
  })

  it('a browser that cannot copy one, and a picture that could not be made, are said in words', async () => {
    copyBlobMock.mockResolvedValue(false)
    renderPage()
    more()
    fireEvent.click(row('Copy picture'))
    expect(await screen.findByText('This browser cannot copy pictures. Use Save picture.')).toBeInTheDocument()
    renderTradeCardPngMock.mockRejectedValue(new Error('canvas'))
    more()
    fireEvent.click(row('Save picture'))
    expect(await screen.findByText('The picture could not be made.')).toBeInTheDocument()
  })
})

describe('TradeDetailPage — what the member writes', () => {
  // Each saved for this page alone: the log and the boards kept the old setup and the old R until they were next read (2026-12-28).
  // And a note: the log shows it, and had read its rows while the note was still on its way there.
  it('a change is told to the whole Journal once it is saved, and so is a note', async () => {
    renderPage()
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'a thought' } })
    fireEvent.blur(screen.getByLabelText('Notes'))
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledWith('/api/j2/trades/t1', expect.objectContaining({ body: JSON.stringify({ notes: 'a thought' }) })))
    // the page's own copy of this trade is written by its address; the whole Journal is told with a rule for which addresses
    const toAll = () => everywhere.mock.calls.filter(([to]) => typeof to === 'function')
    await waitFor(() => expect(toAll()).toHaveLength(1))
    fireEvent.click(screen.getByRole('button', { name: '+ Add stop' }))
    fireEvent.change(screen.getByLabelText('Your stop when you entered'), { target: { value: '47.5' } })
    fireEvent.click(within(screen.getByTestId('trade-outcome-grid')).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(toAll()).toHaveLength(2))
    expect(globalThis.fetch).toHaveBeenCalledWith('/api/j2/trades/t1', expect.objectContaining({ body: JSON.stringify({ originalStop: 47.5 }) }))
    expect(toAll()[0][0]('/api/j2/trades')).toBe(true)
  })

  // Seam 12 fix (Journal / Trade Lifecycle Convergence V1): a confirmed
  // data-loss bug — the Notes textarea previously flushed ONLY on blur, so
  // unmounting (navigate-away) with an uncommitted edit silently discarded
  // it. These pin the fix without depending on real browser blur-before-
  // unmount timing, which jsdom does not reliably provide either.
  describe('Notes draft flush on navigate-away', () => {
    it('flushes an unsaved Notes edit to the server when the page unmounts without ever blurring', () => {
      const { unmount } = renderPage()
      fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'unsaved thought' } })
      // No blur fired — this is exactly the gap onBlur-only flushing left open.
      unmount()
      expect(globalThis.fetch).toHaveBeenCalledWith(
        '/api/j2/trades/t1',
        expect.objectContaining({
          method: 'PATCH',
          body: JSON.stringify({ notes: 'unsaved thought' }),
        }),
      )
    })

    it('saves the edit to ITS trade when the member moves to the next one without the box ever blurring', async () => {
      // An iPhone keeps the box focused through a tap on a button, and Previous / Next reuse this page: only `id` changes.
      render(
        <MemoryRouter initialEntries={['/journal-2-0/trade/t1']}><Link to="/journal-2-0/trade/t2">to the second</Link>
          <Routes><Route path="/journal-2-0/trade/:id" element={<TradeDetailPage />} /></Routes>
        </MemoryRouter>,
      )
      fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'for the first trade' } })
      fireEvent.click(screen.getByText('to the second'))      // no blur: fireEvent.click moves no focus
      await waitFor(() => expect(globalThis.fetch.mock.calls.filter(([u]) => u === '/api/j2/telemetry')).toHaveLength(2))   // CONTROL: the page did move
      const saves = globalThis.fetch.mock.calls.filter(([, i]) => i?.method === 'PATCH').map(([u, i]) => [u, i.body])
      expect(saves).toEqual([['/api/j2/trades/t1', JSON.stringify({ notes: 'for the first trade' })]])
    })

    it('does not fire a PATCH on unmount when the Notes draft was never edited', () => {
      const { unmount } = renderPage()
      unmount()
      expect(globalThis.fetch).not.toHaveBeenCalledWith(
        '/api/j2/trades/t1',
        expect.objectContaining({ method: 'PATCH' }),
      )
    })

    it('still flushes via onBlur for the ordinary case (unchanged behavior)', () => {
      renderPage()
      fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'blurred thought' } })
      fireEvent.blur(screen.getByLabelText('Notes'))
      expect(globalThis.fetch).toHaveBeenCalledWith(
        '/api/j2/trades/t1',
        expect.objectContaining({
          method: 'PATCH',
          body: JSON.stringify({ notes: 'blurred thought' }),
        }),
      )
    })
  })
})

// Finish program, lane KEYS3 (Q6): after a move to a trade's page, keyboard focus lands on the
// trade's own heading (lib/routeFocus.jsx reads `data-route-landing`), so the page's actions are
// the next stops. It used to land before the page: the back link and Previous / Next came
// first, and "Save to Notebook" was the fifth stop. (Since 2026-12-28 it is a row of the "…" menu.)
describe('lane KEYS3 (Q6): the trade page marks its landing on the trade\'s heading', () => {
  const TABBABLE = 'a[href], button:not([disabled]), select, input, textarea, [tabindex]:not([tabindex="-1"])'
  const stopsAfter = (el) => [...document.body.querySelectorAll(TABBABLE)]
    .filter((n) => el.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING)

  it('the landing is the heading, focusable by script only, and it names the trade', async () => {
    renderPage('t1')
    const h1 = await screen.findByRole('heading', { level: 1, name: 'NVDA' })
    expect(document.body.querySelector('[data-route-landing]')).toBe(h1)
    expect(h1.getAttribute('tabindex')).toBe('-1')
  })

  it('Replay, Research and the "…" menu are the next three stops', async () => {
    renderPage('t1')
    const h1 = await screen.findByRole('heading', { level: 1, name: 'NVDA' })
    expect(stopsAfter(h1).slice(0, 3).map((n) => n.getAttribute('aria-label'))).toEqual(['Replay', 'Research', 'More for this trade'])
    // NON-VACUITY: the back link and the Previous / Next buttons are real, and BEFORE the landing
    const back = screen.getByRole('link', { name: /Trades/ })
    expect(h1.compareDocumentPosition(back) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy()
  })
})

// P0.16: the plan-grade card sat below the fold (y about 1176 on a desktop, 1501 on a phone), under the outcome grid, the
// excursion strip and the notes. Since 2026-12-28 the page opens on the result and the chart, and the plan is the next
// thing: with the strip and the empty cards gone it starts at about y 680 on a computer.
describe('P0.16: the plan-grade card is high on the page', () => {
  beforeEach(() => latchNotebookFlags({ notebook_plan_grading_enabled: true }))
  afterEach(() => __resetNotebookFlags())

  it('comes right after the result and the chart, above the notes', async () => {
    renderPage('t1')
    const stub = await screen.findByTestId('plan-grade-stub')
    const before = (el) => el.compareDocumentPosition(stub) & Node.DOCUMENT_POSITION_FOLLOWING
    expect(before(screen.getByTestId('trade-outcome-grid'))).toBeTruthy()
    expect(before(await screen.findByTestId('chart', {}, { timeout: 8000 }))).toBeTruthy()
    expect(before(screen.getByRole('heading', { name: 'Notes and tags' }))).toBeFalsy()
  })

  it('is still below the page header, and is rendered ONCE (moved, not copied)', async () => {
    renderPage('t1')
    const stub = await screen.findByTestId('plan-grade-stub')
    const h1 = screen.getByRole('heading', { level: 1, name: 'NVDA' })
    expect(h1.compareDocumentPosition(stub) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.getAllByTestId('plan-grade-stub')).toHaveLength(1)
  })

  it('NON-VACUITY: with the flag off there is no card at all, and the result is still there', () => {
    __resetNotebookFlags()
    latchNotebookFlags({ notebook_plan_grading_enabled: false })
    renderPage('t1')
    expect(screen.queryByTestId('plan-grade-stub')).toBeNull()
    expect(screen.getByTestId('trade-outcome-grid')).toBeInTheDocument()
  })
})
