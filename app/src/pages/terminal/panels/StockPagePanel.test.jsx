// PAGE: one stock's stored numbers in plain sentences; a missing number says nothing; a failed read is never an empty page.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { SWRConfig } from 'swr'
vi.mock('../../../hooks/useLivePrices', () => ({ default: () => ({ prices: { ZZA: { price: 134.93, change_pct: -4.6 } } }) }))
vi.mock('./ChartPanel', () => ({ default: ({ sym }) => <div data-testid="chart">{sym}</div> }))
import { expectNoAxeViolations } from '../../journal-2-0/a11y/axeHarness'
import { PanelListContext } from '../../../components/terminal'
import { BY_CODE } from '../functions'
import { ROW_COLUMNS, SECTIONS, marketRows, ratingRows, rowUrl, standsOut, whatItIs } from './stockPageModel'
import StockPagePanel from './StockPagePanel'

const ROW = { ticker: 'ZZA', company: 'Zed Corp', industry: 'Semiconductors', market_cap: 3.39e12, price: 138, chg_pct_1d: 2, next_earnings_date: '2030-02-24', days_to_earnings: 51, uct_composite: 63, rs_rank: 28,
  rev_growth: 103.2, eps_growth: 107.7, eps_beat_streak: 12, dist_52w_high_pct: -42.96, pct_vs_sma50: -18, pct_vs_sma200: -30, accdis: 'E', shares_chg_1y: -0.82, analyst_consensus: 'Buy', pt_target: 246.18, pt_upside_pct: 77.3, short_float_pct: 1.45, short_ratio: 1 }
let row, open, run
beforeEach(() => {
  row = [200, { ticker: 'ZZA', row: ROW, stale: false }]; open = vi.fn(); run = vi.fn()
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    const u = String(url)
    const [status, body] = u.includes('/screener/row/') ? row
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

it('every button on the page is a registered stock tool, and the row asks for each column once', () => {
  for (const [, code] of SECTIONS) expect(BY_CODE[code]?.ticker, code).toBeTruthy()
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
