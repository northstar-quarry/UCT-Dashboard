// PAGE: one stock's stored numbers in plain sentences; a missing number says nothing; a failed read is never an empty page.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { SWRConfig } from 'swr'
vi.mock('../../../hooks/useLivePrices', () => ({ default: () => ({ prices: { ZZA: { price: 134.93, change_pct: -4.6 } } }) }))
vi.mock('./ChartPanel', () => ({ default: ({ sym }) => <div data-testid="chart">{sym}</div> }))
import { expectNoAxeViolations } from '../../journal-2-0/a11y/axeHarness'
import { PanelListContext } from '../../../components/terminal'
import { BY_CODE } from '../functions'
import { FUND_SECTIONS, ROW_COLUMNS, SECTIONS, fundHolds, marketRows, ratingRows, rowUrl, standsOut, valueRows, whatItIs, withReportDate } from './stockPageModel'
import StockPagePanel from './StockPagePanel'

const ROW = { ticker: 'ZZA', company: 'Zed Corp', industry: 'Semiconductors', market_cap: 3.39e12, price: 138, chg_pct_1d: 2, next_earnings_date: '2030-02-24', days_to_earnings: 51, uct_composite: 63, rs_rank: 28,
  rev_growth: 103.2, eps_growth: 107.7, eps_beat_streak: 12, dist_52w_high_pct: -42.96, pct_vs_sma50: -18, pct_vs_sma200: -30, accdis: 'E', shares_chg_1y: -0.82, analyst_consensus: 'Buy', pt_target: 246.18, pt_upside_pct: 77.3, short_float_pct: 1.45, short_ratio: 1 }
let row, open, run, strip, holds
beforeEach(() => {
  strip = {}; holds = [200, { symbol: 'ZZA', holdings: [] }]; row = [200, { ticker: 'ZZA', row: ROW, stale: false }]; open = vi.fn(); run = vi.fn()
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    const u = String(url)
    const [status, body] = u.includes('/screener/row/') ? row : u.includes('snapshot-batch') ? [200, strip] : u.includes('/etf/holdings/') ? holds
      : u.includes('groups/peers') ? [200, { peers: ['ZZB'] }]
        : u.includes('/screener/rows') ? [200, { rows: { ZZB: { row: { ticker: 'ZZB', company: 'Bee', price: 10, chg_pct_1d: 1, rs_rank: 90 }, stale: false } }, missing: [] }]
          : [200, { status: 'ok', from: '2029-12-28', to: '2030-01-04', absent: [], rows: [{ symbol: 'ZZA', move: 1, changes: [{ group: 'strength', tone: 'down', text: 'RS rank 28, was 41' }] }] }]
    return { ok: status < 400, status, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body) }
  }))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
const show = (sym = 'ZZA') => render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}><PanelListContext.Provider value={{ run, open }}><StockPagePanel sym={sym} /></PanelListContext.Provider></SWRConfig>)

it('shows the live price, what stands out for and against, and its peers', async () => {
  const { container } = show()
  expect((await screen.findByTestId('terminal-page-what')).textContent).toBe('ZZA · Semiconductors · worth $3.39T · next report expected Feb 24')
  expect(screen.getByTestId('terminal-page-price').textContent).toBe('$134.93 -4.60%')
  const stands = screen.getByTestId('terminal-page-stands').textContent
  expect(stands).toContain('For: Sales grew 103% and earnings 108% last quarter from a year earlier')
  expect(stands).toContain('Against: 43% below its 52-week high')
  await waitFor(() => expect(screen.getByTestId('terminal-page-peers').textContent).toContain('ZZB'))
  await waitFor(() => expect(screen.getByTestId('terminal-page-week').textContent).toContain('RS rank 28, was 41'))
  fireEvent.click(screen.getByTestId('page-stock-ZZB'))
  expect(run).toHaveBeenCalledWith('$ZZB STOCK')
  fireEvent.click(screen.getByText('Financials'))
  expect(open).toHaveBeenCalledWith('ZZA FA')
  await expectNoAxeViolations(container)
})

it('names the strip\'s report date, so one screen never shows two; a past or missing one leaves the row\'s', async () => {
  strip = { ZZA: { name: 'Zed Corp', next_earnings: '2099-02-17' } }
  show()
  await waitFor(() => expect(screen.getByTestId('terminal-page-what').textContent).toContain('next report expected Feb 17'))
  expect(withReportDate(ROW, '2030-01-07', '2030-01-04').days_to_earnings).toBe(3)
  expect(withReportDate(ROW, '2029-12-01', '2030-01-04')).toBe(ROW)
  expect(withReportDate(ROW, '', '2030-01-04')).toBe(ROW)
})

it('a fund shows what it holds, and no company measures, analysts or reports', async () => {
  row = [200, { ticker: 'ZZA', stale: false, row: { ticker: 'ZZA', company: 'Zed Fund', is_etf: 1, industry: 'Asset Management', price: 10, iv_rank: 7 } }]
  holds = [200, { symbol: 'ZZA', holdings: [...Array(12)].map((_, i) => ({ sym: `ZH${i}`, name: `H${i}`, weight: 12 - i })) }]
  const { container } = show()
  await waitFor(() => expect(screen.getByTestId('terminal-page-holds').textContent).toContain('ZH0'))
  const text = screen.getByTestId('terminal-page-holds').textContent
  expect(text).toContain('12 holdings')
  expect(text).toContain('The ten largest are 75% of the fund.')
  expect(text).not.toContain('ZH8')
  expect(screen.queryByTestId('terminal-page-value')).toBeNull()
  expect(screen.queryByText('Financials')).toBeNull()
  await waitFor(() => expect(screen.getByTestId('terminal-page-peers').textContent).toContain('RS rank'))
  expect(screen.getByTestId('terminal-page-peers').textContent).not.toContain('Forward P/E')
  expect(screen.getByTestId('terminal-page-market').textContent).toContain('7 of 100')
  expect(screen.getByTestId('terminal-page').textContent).not.toContain('Analysts')
  await expectNoAxeViolations(container)
  cleanup(); holds = [200, { symbol: 'ZZA', holdings: [] }]; show()
  await waitFor(() => expect(screen.getByTestId('terminal-page-holds').textContent).toContain('No stock holdings are on hand for ZZA.'))
  expect(fundHolds({ holdings: [{ sym: 'A', weight: null }] })).toBeNull()
})

it('a bank is shown a bank\'s measures; insider buying is told in dollars, and a small staff plan is not news', () => {
  expect(valueRows({ industry: 'Banks - Diversified', pb: 2.46, roe: 16.16, gross_margin: 49.6 }).map(([k, v]) => `${k} ${v}`)).toEqual([
    'Price to expected earnings (forward P/E) n/a', 'Price to book value 2.5', 'Return on equity 16.2%', 'Return on assets n/a', 'Dividend yield n/a'])
  expect(valueRows({ industry: 'Semiconductors' }).map(([k]) => k)).toContain('Gross margin')
  expect(valueRows({ industry: 'Software', pe_fwd: -32.3 })[0][1]).toBe('none, a loss is expected')
  expect(valueRows({ industry: 'Software', pe_fwd: 14.76 })[0][1]).toBe('14.8')
  expect(standsOut({ insider_buys_30d: 30, insider_buy_value_30d: 117204 })).toEqual([])
  expect(standsOut({ insider_buys_30d: 14, insider_buy_value_30d: 1731052 })[0].text).toBe('Insiders bought $1.7M of its stock in the last 30 days (14 filings)')
})

it('a failed read, an unknown stock and no ticker each say what they are', async () => {
  row = [500, {}]; show()
  expect((await screen.findByTestId('terminal-page-error')).textContent).toContain('The ZZA page could not be read just now.')
  cleanup(); row = [404, {}]; show()
  expect((await screen.findByTestId('terminal-page-missing')).textContent).toContain('UCT holds no page of numbers for ZZA.')
  cleanup(); show(null)
  expect(screen.getByText('PAGE needs a ticker.')).toBeTruthy()
})

it('the pure half: missing numbers are silent, ordinary ones are not news, zero is a number', () => {
  expect(standsOut({})).toEqual([])
  expect(standsOut({ rev_growth: 8, eps_growth: 5, rs_rank: 55, dist_52w_high_pct: -12, pct_vs_sma50: 2, pct_vs_sma200: -1, accdis: 'C', shares_chg_1y: 0.4, short_float_pct: 3, days_to_earnings: 40, net_margin: 9 })).toEqual([])
  expect(standsOut({ days_to_earnings: 0, dist_52w_high_pct: 0 }).map((f) => f.text)).toEqual(['At its 52-week high', 'Reports earnings today'])
  expect(standsOut({ rev_growth: -12, eps_growth: 40 }).map((f) => [f.good, f.text])).toEqual([[true, 'Earnings grew 40% last quarter from a year earlier'], [false, 'Sales fell 12% last quarter from a year earlier']])
  expect(ratingRows({ uct_composite: 0, rs_rank: null }).map((r) => r.v)).toEqual([0])
  expect(marketRows({})[0]).toEqual(['Analysts say', 'n/a'])
  expect(whatItIs('SPY', { is_etf: 1, industry: 'Exchange Traded Fund', days_to_earnings: -3, next_earnings_date: '2020-01-01' })).toBe('SPY · Fund')
})

it('a property trust leads with its yield, a mortgage trust is read on book value, and a payer shows its yield', () => {
  const O = { industry: 'REIT - Retail', dividend_yield: 5.56, pb: 1.4, ps: 9, net_margin: 21.8, fcf_yield: 7.1, debt_to_equity: 0.79, pe_fwd: 38, gross_margin: 69.7 }
  expect(valueRows(O).map(([k, v]) => `${k} ${v}`)).toEqual(['Dividend yield 5.6%', 'Price to book value 1.4', 'Price to sales 9.0', 'Net margin 21.8%',
    'Free cash flow yield 7.1%', 'Debt to equity 0.79', 'Price to expected earnings (forward P/E) 38.0'])
  expect(valueRows({ industry: 'REIT - Mortgage', dividend_yield: 17.6, pb: 0.85, roe: 0.48 }).slice(0, 3).map(([k]) => k)).toEqual(['Dividend yield', 'Price to book value', 'Return on equity'])
  expect(valueRows({ industry: 'Telecom Services', dividend_yield: 4.63 }).at(-1)).toEqual(['Dividend yield', '4.6%'])
  expect(valueRows({ industry: 'Software', dividend_yield: 0 }).map(([k]) => k)).not.toContain('Dividend yield')
  expect(marketRows({ analyst_consensus: 'Hold', pt_target: 77.47, pt_upside_pct: 31.1 })[0][1]).toBe('Hold, average target $77.47 (+31%)')
})

it('every button on the page is a registered stock tool, and the row asks for each column once', () => {
  for (const [, code] of [...SECTIONS, ...FUND_SECTIONS]) expect(BY_CODE[code]?.ticker, code).toBeTruthy()
  expect(new Set(ROW_COLUMNS).size).toBe(ROW_COLUMNS.length)
  expect(rowUrl('BRK.B')).toContain('/row/BRK.B?columns=company,')
})

it('the wheel over the chart moves the page; with Ctrl, or sideways, it is the chart\'s', async () => {
  show()
  const chart = await screen.findByTestId('chart')
  const seen = vi.fn()
  chart.addEventListener('wheel', seen)
  const wheel = (init) => { const e = new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init }); chart.dispatchEvent(e); return e }
  expect(wheel({ deltaY: 120 }).defaultPrevented).toBe(false)
  expect(seen).not.toHaveBeenCalled()
  wheel({ deltaY: 120, ctrlKey: true })
  wheel({ deltaX: 120, deltaY: 5 })
  expect(seen).toHaveBeenCalledTimes(2)
})
