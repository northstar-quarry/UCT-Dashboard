// CoinGecko's paid plan requires "Data provided by CoinGecko" beside any value it supplies.
// The credit must show exactly when the server says the Bitcoin price is CoinGecko's, and
// never on an FMP or Yahoo fallback price (or the old payload with no `source`).
import { render, screen, fireEvent } from '@testing-library/react'
import { renderWithProviders } from '../../test-utils'
import { vi, test, expect, describe } from 'vitest'
import CoinGeckoCredit, { COINGECKO_CREDIT, COINGECKO_URL } from './CoinGeckoCredit'
import FuturesStrip from '../tiles/FuturesStrip'
import { rowsFromSnapshot } from '../../pages/charts/widgets/indexesModel'
import { bitcoinRow, snapshotBtcSourceName, snapshotRead } from '../../pages/terminal/panels/marketsBoardModel'

vi.mock('swr', () => ({
  default: () => ({ data: undefined, error: undefined, mutate: vi.fn(), isLoading: false }),
  useSWRConfig: () => ({ mutate: vi.fn() }),
  preload: vi.fn(),
}))
vi.mock('../../utils/prefetchBars', () => ({
  prefetchAllTimeframes: vi.fn(), prefetchBars: vi.fn(), prefetchBar: vi.fn(), default: vi.fn(),
}))
vi.mock('../StockChart', () => ({ default: () => <div data-testid="stock-chart-stub" /> }))

const ETFS = {
  QQQ: { price: '495.79', chg: '+0.50%', css: 'pos' },
  SPY: { price: '580.00', chg: '+0.40%', css: 'pos' },
  IWM: { price: '210.00', chg: '+0.10%', css: 'pos' },
  DIA: { price: '430.00', chg: '+0.20%', css: 'pos' },
  VIX: { price: '19.62', chg: '-3.30%', css: 'neg' },
}
const snap = (source) => ({
  futures: { BTC: { price: '52,156.00', chg: '-11.96%', css: 'neg', ...(source ? { source } : {}) } },
  etfs: ETFS,
})

describe('CoinGeckoCredit', () => {
  test('renders the required credit, linked to CoinGecko, for source CoinGecko', () => {
    render(<CoinGeckoCredit source="CoinGecko" />)
    const a = screen.getByTestId('coingecko-credit')
    expect(a).toHaveTextContent('Data provided by CoinGecko')
    expect(COINGECKO_CREDIT).toBe('Data provided by CoinGecko')
    expect(a.getAttribute('href')).toBe(COINGECKO_URL)
    expect(COINGECKO_URL).toBe('https://www.coingecko.com')
    expect(a.getAttribute('rel')).toContain('noopener')
  })

  test.each(['FMP', 'Yahoo', undefined, null, '', 'coingecko'])('renders nothing for source %s', (source) => {
    const { container } = render(<CoinGeckoCredit source={source} />)
    expect(container).toBeEmptyDOMElement()
  })
})

describe('the dashboard strip', () => {
  test('shows the credit on the BTC tile when the price is CoinGecko\'s', () => {
    renderWithProviders(<FuturesStrip data={snap('CoinGecko')} hideQuote />)
    expect(screen.getAllByTestId('coingecko-credit')).toHaveLength(1)
  })

  test.each(['FMP', 'Yahoo', undefined])('shows no credit when the source is %s', (source) => {
    renderWithProviders(<FuturesStrip data={snap(source)} hideQuote />)
    expect(screen.queryByTestId('coingecko-credit')).toBeNull()
  })

  test('following the credit does not open the tile\'s ticker popup', () => {
    renderWithProviders(<FuturesStrip data={snap('CoinGecko')} hideQuote />)
    fireEvent.click(screen.getByTestId('coingecko-credit'))
    expect(screen.queryByTestId('chart-modal')).toBeNull()
  })

  test('control: a click on the tile itself does open the popup (so the test above can fail)', () => {
    renderWithProviders(<FuturesStrip data={snap('CoinGecko')} hideQuote />)
    fireEvent.click(screen.getByTestId('ticker-BTC'))
    expect(screen.getByTestId('chart-modal')).toBeInTheDocument()
  })
})

describe('the Indexes widget and the Terminal markets board carry the source', () => {
  test('rowsFromSnapshot keeps source on BTC only when the server named one', () => {
    const btc = (d) => rowsFromSnapshot(d, []).find((r) => r.sym === 'BTC')
    expect(btc(snap('CoinGecko'))).toEqual({ sym: 'BTC', price: '52,156.00', chg: '-11.96%', source: 'CoinGecko' })
    expect(btc(snap())).toEqual({ sym: 'BTC', price: '52,156.00', chg: '-11.96%' })
    expect(rowsFromSnapshot(snap('CoinGecko'), []).filter((r) => 'source' in r)).toHaveLength(1)
  })

  test('the markets board names the snapshot Bitcoin source and keeps it on the row', () => {
    const view = snapshotRead(snap('CoinGecko'))
    expect(view.btc.source).toBe('CoinGecko')
    expect(bitcoinRow(null, undefined, view.btc)).toMatchObject({ from: 'snapshot', source: 'CoinGecko' })
    expect(snapshotRead(snap()).btc).not.toHaveProperty('source')
    expect([snapshotBtcSourceName('CoinGecko'), snapshotBtcSourceName('FMP'), snapshotBtcSourceName('Yahoo'),
      snapshotBtcSourceName(undefined)]).toEqual(['CoinGecko', 'FMP', 'Yahoo Finance', 'Yahoo Finance'])
  })
})

// ⭐ (2026-12-05) CoinGecko's change is its rolling 24-hour change, not the change on the day: every
// surface that shows it says "24h" (and the hover says what it is). Any other source: unchanged.
describe('the 24h label', () => {
  test('chgWithSpan marks a CoinGecko change only', async () => {
    const { chgWithSpan, chgTitle } = await import('./CoinGeckoCredit')
    expect(chgWithSpan('-1.20%', 'CoinGecko')).toBe('-1.20% 24h')
    expect(chgWithSpan('-1.20%', 'FMP')).toBe('-1.20%')
    expect(chgWithSpan('-1.20%', undefined)).toBe('-1.20%')
    expect(chgWithSpan('—', 'CoinGecko')).toBe('—')               // no figure: no span
    expect(chgWithSpan(null, 'CoinGecko')).toBeNull()
    expect(chgTitle('CoinGecko')).toMatch(/last 24 hours/)
    expect(chgTitle('Yahoo')).toBeUndefined()
  })

  test('the strip (and the Morning Wire, which renders the same cell) says 24h on a CoinGecko Bitcoin tile', () => {
    renderWithProviders(<FuturesStrip data={snap('CoinGecko')} hideQuote />)
    const chg = screen.getByText('-11.96% 24h')
    expect(chg.getAttribute('title')).toMatch(/last 24 hours/)
    expect(screen.getByText('+0.50%')).toBeInTheDocument()           // QQQ keeps its day change
  })

  test.each(['FMP', 'Yahoo', undefined])('the strip shows the bare change when the source is %s', (source) => {
    renderWithProviders(<FuturesStrip data={snap(source)} hideQuote />)
    expect(screen.getByText('-11.96%')).toBeInTheDocument()
    expect(screen.queryByText(/24h/)).toBeNull()
  })
})

// (2026-12-30) A LIST of quotes (a watchlist, Today's card, search results) shows ONE credit while a symbol on screen
// is priced by CoinGecko: a row's hover title is no credit on a phone, where nothing hovers.
describe('listCreditSource: the credit a list of quotes owes', () => {
  const PRICES = { ZZZUSD: { price: 2, source: 'CoinGecko' }, BTCUSD: { price: 90000, source: 'FMP' }, NVDA: { price: 181.2 } }

  test('CoinGecko while a symbol the list shows is priced by it, from a map or from a reader', async () => {
    const { listCreditSource, COINGECKO_SOURCE } = await import('./CoinGeckoCredit')
    expect(listCreditSource(['NVDA', 'ZZZUSD'], PRICES)).toBe(COINGECKO_SOURCE)
    expect(listCreditSource(['NVDA', 'ZZZUSD'], (s) => PRICES[s])).toBe(COINGECKO_SOURCE)
    render(<CoinGeckoCredit source={listCreditSource(['NVDA', 'ZZZUSD'], PRICES)} />)
    expect(screen.getByTestId('coingecko-credit')).toHaveTextContent('Data provided by CoinGecko')
  })

  test('nothing for prices that are not CoinGecko\'s, for a coin that is NOT on screen, and before a quote lands', async () => {
    const { listCreditSource } = await import('./CoinGeckoCredit')
    expect(listCreditSource(['NVDA', 'BTCUSD'], PRICES)).toBeNull()      // FMP prices Bitcoin: no credit is owed
    expect(listCreditSource(['NVDA'], PRICES)).toBeNull()                // the CoinGecko coin is in the store, not in the list
    expect(listCreditSource(['ZZZUSD'], {})).toBeNull()
    expect(listCreditSource(['ZZZUSD'], undefined)).toBeNull()
    expect(listCreditSource(['ZZZUSD'], () => null)).toBeNull()
    expect(listCreditSource(undefined, PRICES)).toBeNull()
    const { container } = render(<CoinGeckoCredit source={listCreditSource(['NVDA', 'BTCUSD'], PRICES)} />)
    expect(container).toBeEmptyDOMElement()
  })
})
