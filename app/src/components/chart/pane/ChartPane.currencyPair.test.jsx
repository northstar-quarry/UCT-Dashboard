// The chart pane for a currency pair (BTCUSD, dark behind the server switch CRYPTO_BARS_ENABLED).
//   * a stock asks nothing about pairs and is drawn as ever: its timeframe, the session switch,
//     the market clock, the stock day change;
//   * BTCUSD with the switch off (404) is drawn exactly like any other symbol;
//   * BTCUSD the server admits: the chart keeps the timeframe asked, intraday included (since
//     2026-12-04 the server serves 1-60 minute bars around the clock), every hour shown and no
//     pre/post-market shading, no live ticks, the daily-only warm-up and the pair's name; the stock
//     session switch and the market clock are gone; no company lookup is made for it; the header
//     shows the price with the SOURCE and that source's own time, and never says "live";
//   * a compact pane does not read the quote at all.
// Every price here is invented.
import { render, screen, cleanup, waitFor } from '@testing-library/react'
import { vi, test, expect, beforeEach, afterEach } from 'vitest'
import { SWRConfig } from 'swr'

const { stockChartSpy, metaSpy } = vi.hoisted(() => ({ stockChartSpy: vi.fn(), metaSpy: vi.fn(() => null) }))
vi.mock('../../StockChart', () => ({ default: (props) => { stockChartSpy(props); return <span data-testid="chart-sym">{props.sym}</span> } }))
vi.mock('../SymbolSearch', async () => {
  const { forwardRef, useImperativeHandle } = await import('react')
  return { default: forwardRef((_p, ref) => { useImperativeHandle(ref, () => ({ openWith: () => {} })); return <span /> }) }
})
vi.mock('../ChartSettingsModal', () => ({ default: () => null }))
vi.mock('../../../pages/charts/widgets/ChartMarketClock', () => ({ default: () => <span data-testid="market-clock" /> }))
vi.mock('../../../pages/charts/widgets/ChartDayGain', () => ({ default: () => <span data-testid="stock-day-gain" /> }))
vi.mock('../../../pages/charts/widgets/TimeframeMenu', () => ({ default: () => <div data-testid="tf-menu" /> }))
vi.mock('../../../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: () => {} }) }))
vi.mock('../../../hooks/useFundamentalSnapshot', () => ({ default: () => ({ data: null, isLoading: false }) }))
vi.mock('../../../hooks/usePreferences', () => ({ default: () => ({ prefs: {}, setPref: () => {}, loading: false }) }))
vi.mock('../../../hooks/useThemeIndexBars', () => ({ default: () => ({ isIndex: false, bars: null, name: null, sector: null, loading: false }) }))
vi.mock('../../../hooks/useTickerMeta', () => ({ default: (sym) => metaSpy(sym) }))
vi.mock('../../../hooks/useMarketOpen', () => ({ default: () => ({ isOpen: true, isPremarket: false, isExtended: false }) }))
vi.mock('../../../utils/extSession', () => ({ getExtSessionCached: () => ({ session: null }) }))

import ChartPane from './ChartPane'

const PAIRS = { source: 'FMP', pairs: [{ symbol: 'BTCUSD', name: 'Bitcoin', base: 'BTC', quote: 'USD' }] }
const QUOTE = { symbol: 'BTCUSD', source: 'FMP', state: 'fresh', price: 41234.5, change_pct: 1.2, as_of: 1794657600 }
const ok = (body) => ({ ok: true, status: 200, json: async () => body })
const no = (status) => ({ ok: false, status, json: async () => ({}) })
let routes
let fetchMock
beforeEach(() => {
  stockChartSpy.mockClear(); metaSpy.mockClear()
  routes = {}
  fetchMock = vi.fn(async (url) => (url in routes ? (typeof routes[url] === 'number' ? no(routes[url]) : ok(routes[url])) : no(404)))
  globalThis.fetch = fetchMock
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

const urls = () => fetchMock.mock.calls.map(([u]) => String(u))
const crypto = () => urls().filter((u) => u.startsWith('/api/crypto/'))
const draw = (props) => render(
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
    <ChartPane tf="60" stored={{ indicatorInstances: [] }} onStore={() => {}} onTfChange={() => {}} {...props} />
  </SWRConfig>,
)
const chart = () => stockChartSpy.mock.calls.at(-1)[0]
// (2026-12-19) every pane's header is the main chart's one row: its session switch is the short RTH | EXT form
const sessionSwitch = () => screen.queryByRole('button', { name: 'RTH' })

test('a non-pair shaped like one (SOLUSD the server does not list) is drawn like any other symbol', async () => {
  routes['/api/crypto/pairs?symbol=SOLUSD'] = { source: 'FMP', pairs: [] }
  draw({ sym: 'SOLUSD' })
  await waitFor(() => expect(crypto()).toEqual(['/api/crypto/pairs?symbol=SOLUSD']))
  await new Promise((r) => setTimeout(r, 30))
  expect(chart().tf).toBe('60')
  expect(chart().forceExtendedHours).toBeUndefined()
  expect(sessionSwitch()).not.toBeNull()
})

test('a stock asks nothing about pairs and keeps its timeframe, session switch and clock', async () => {
  draw({ sym: 'NVDA' })
  await new Promise((r) => setTimeout(r, 30))
  expect(crypto()).toEqual([])
  expect(chart().tf).toBe('60')
  expect(chart().breadthSeries).toBeUndefined()
  expect(chart().liveUpdates).not.toBe(false)
  expect(sessionSwitch()).not.toBeNull()
  expect(screen.queryByTestId('market-clock')).not.toBeNull()
  expect(screen.queryByTestId('chart-source-note')).toBeNull()
  expect(metaSpy).toHaveBeenCalledWith('NVDA')
})

test('the fund BTC is a stock here', async () => {
  draw({ sym: 'BTC' })
  await new Promise((r) => setTimeout(r, 30))
  expect(crypto()).toEqual([])
  expect(chart().tf).toBe('60')
  expect(screen.queryByTestId('chart-source-note')).toBeNull()
})

test('BTCUSD with the switch off is drawn like any other symbol, and the quote is never read', async () => {
  routes['/api/crypto/pairs?symbol=BTCUSD'] = 404
  draw({ sym: 'BTCUSD' })
  await waitFor(() => expect(crypto()).toEqual(['/api/crypto/pairs?symbol=BTCUSD']))
  await new Promise((r) => setTimeout(r, 30))
  expect(crypto()).toEqual(['/api/crypto/pairs?symbol=BTCUSD'])
  expect(chart().tf).toBe('60')
  expect(chart().breadthSeries).toBeUndefined()
  expect(chart().liveUpdates).not.toBe(false)
  expect(sessionSwitch()).not.toBeNull()
  expect(screen.queryByTestId('market-clock')).not.toBeNull()
  expect(screen.queryByTestId('chart-source-note')).toBeNull()
  expect(metaSpy).toHaveBeenCalledWith('BTCUSD')
})

test('an admitted pair: its intraday pane stays intraday, round the clock, no live ticks, no stock session, no clock', async () => {
  routes['/api/crypto/pairs?symbol=BTCUSD'] = PAIRS
  routes['/api/crypto/quote/BTCUSD'] = QUOTE
  draw({ sym: 'BTCUSD' })
  await waitFor(() => expect(chart().breadthSeries).toBe(true))
  expect(chart().tf).toBe('60')
  expect(chart().forceExtendedHours).toBe(true)          // every hour of the day is drawn
  expect(chart().roundTheClock).toBe(true)               // and none of it is shaded as pre/post market
  expect(chart().liveUpdates).toBe(false)
  expect(chart().watermarkName).toBe('Bitcoin')
  expect(chart().barsOverride).toBeUndefined()            // /api/bars serves it; nothing is handed in
  expect(sessionSwitch()).toBeNull()
  expect(screen.queryByTestId('market-clock')).toBeNull()
  expect(screen.queryByTestId('stock-day-gain')).toBeNull()
  expect(metaSpy.mock.calls.at(-1)).toEqual([null])       // no company lookup for a pair
})

test('an admitted pair on a weekly pane is weekly', async () => {
  routes['/api/crypto/pairs?symbol=BTCUSD'] = PAIRS
  routes['/api/crypto/quote/BTCUSD'] = QUOTE
  draw({ sym: 'BTCUSD', tf: 'W' })
  await waitFor(() => expect(chart().breadthSeries).toBe(true))
  expect(chart().tf).toBe('W')
})

test('the header shows the price with its source and the source\'s own time, and never says live', async () => {
  routes['/api/crypto/pairs?symbol=BTCUSD'] = PAIRS
  routes['/api/crypto/quote/BTCUSD'] = QUOTE
  draw({ sym: 'BTCUSD' })
  const note = await screen.findByTestId('chart-source-note')
  await waitFor(() => expect(note.textContent).toBe('41,234.50 · FMP, Nov 14, 7:00 AM ET'))
  // (2026-12-24) the day change is a stock's: dollars and percent, coloured by direction, its source in the hover text
  const gain = document.querySelector('[data-day-gain]')
  expect(gain.textContent).toBe('+488.95 (+1.20%)')
  expect(gain.getAttribute('data-day-gain')).toBe('up')
  expect(gain.style.color).not.toBe('')
  expect(gain.getAttribute('title')).toContain('Source: FMP')
  expect(note.getAttribute('title')).toBe("Source: FMP, price as of Nov 14, 7:00 AM ET. Trades around the clock: every hour of every day is charted, weekends included. The price is read again every second or two, and the newest candle follows it.")
  expect(`${note.textContent} ${note.getAttribute('title')}`).not.toMatch(/\blive\b|real.?time|streaming/i)
  expect(note.getAttribute('style') || '').not.toMatch(/color|#[0-9a-f]{3}/i)
})

// (2026-12-27) CLOUDUSD, 38 days without a trade, read as any other coin does, a day's move beside it
test('a coin that stopped trading: its last price and how long ago, and no day change', async () => {
  routes['/api/crypto/pairs?symbol=BTCUSD'] = PAIRS
  routes['/api/crypto/quote/BTCUSD'] = { ...QUOTE, state: 'stale', old: true, change_pct: null, as_of: Math.floor(Date.now() / 1000) - 38 * 86400 - 60 }
  draw({ sym: 'BTCUSD' })
  await waitFor(() => expect(screen.getByTestId('chart-source-note').textContent).toBe('41,234.50 · Last traded 38 days ago'))
  expect(screen.getByTestId('chart-source-note').getAttribute('title')).toContain("not today's")
  expect(document.querySelector('[data-day-gain], [data-day-gain-pending]')).toBeNull()
})

test('before a price arrives, and when none does, the header names the source and draws no number', async () => {
  routes['/api/crypto/pairs?symbol=BTCUSD'] = PAIRS
  routes['/api/crypto/quote/BTCUSD'] = { symbol: 'BTCUSD', source: 'FMP', state: 'failed', price: null }
  draw({ sym: 'BTCUSD' })
  const note = await screen.findByTestId('chart-source-note')
  await waitFor(() => expect(crypto()).toContain('/api/crypto/quote/BTCUSD'))
  await new Promise((r) => setTimeout(r, 30))
  expect(document.querySelector('[data-day-gain], [data-day-gain-pending]')).toBeNull()
  expect(note.textContent).toBe('FMP bars')
  expect(note.getAttribute('title')).toContain('Source: FMP.')
})

// (2026-12-19) a compact pane draws the main chart's full header (fitted by the row's ladder), so it reads the quote too
test('a compact pane is still a pair chart and reads its quote for the header, as a full pane does', async () => {
  routes['/api/crypto/pairs?symbol=BTCUSD'] = PAIRS
  routes['/api/crypto/quote/BTCUSD'] = QUOTE
  draw({ sym: 'BTCUSD', density: 'compact' })
  await waitFor(() => expect(chart().breadthSeries).toBe(true))
  await new Promise((r) => setTimeout(r, 30))
  expect(chart().tf).toBe('60')
  expect(chart().liveUpdates).toBe(false)
  await waitFor(() => expect(crypto()).toEqual(['/api/crypto/pairs?symbol=BTCUSD', '/api/crypto/quote/BTCUSD']))
})

test('a switch away from a coin never hands the new symbol the coin\'s name or its round-the-clock session', async () => {
  routes['/api/crypto/pairs?symbol=BTCUSD'] = PAIRS
  routes['/api/crypto/quote/BTCUSD'] = QUOTE
  const value = { provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }
  const el = (sym) => <SWRConfig value={value}><ChartPane sym={sym} tf="60" stored={{ indicatorInstances: [] }} onStore={() => {}} onTfChange={() => {}} /></SWRConfig>
  const view = render(el('BTCUSD'))
  await waitFor(() => expect(chart().watermarkName).toBe('Bitcoin'))
  view.rerender(el('NVDA'))                                   // asked for, not drawn yet: the header still names BTCUSD
  expect(chart().sym).toBe('NVDA')
  for (const [p] of stockChartSpy.mock.calls.filter(([q]) => q.sym === 'NVDA')) {
    expect(p.watermarkName).toBeUndefined()
    expect(p.breadthSeries).toBeUndefined()
    expect(p.roundTheClock).toBeUndefined()
  }
  // and back: from the first render BTCUSD is a coin again, before the chart has drawn it
  view.rerender(el('BTCUSD'))
  expect(chart().watermarkName).toBe('Bitcoin')
  expect(chart().forceExtendedHours).toBe(true)
})

test.each(['60', 'D'])('a ratio of two coins has no session to switch, a ratio with a stock does (%s)', (tf) => {
  draw({ sym: 'NVDA/BTCUSD', tf })
  expect(sessionSwitch()).toBeTruthy()
  cleanup()
  draw({ sym: 'ETHUSD/BTCUSD', tf })
  expect(sessionSwitch()).toBeNull()
})
