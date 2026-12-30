import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react'
import { SWRConfig } from 'swr'

const pane = { last: null, api: { frameRange: vi.fn(() => true) } }
vi.mock('../chart/pane/ChartPane', () => ({
  default: (props) => {
    pane.last = props
    props.stockChartProps?.onDateNavApi?.(pane.api)
    return <div data-testid="pane" data-tf={props.tf} data-tfbar={String(props.showTfBar)} />
  },
}))
vi.mock('./haptics', () => ({ default: { tap() {}, success() {}, warn() {} } }))
const market = { current: { isOpen: true } }
vi.mock('../../hooks/useMarketOpen', () => ({ default: () => market.current }))
vi.mock('../../pages/charts/widgets/DockEarnings', () => ({ default: ({ sym }) => <div>earnings table {sym}</div> }))
vi.mock('../../pages/charts/widgets/DockNews', () => ({ default: ({ sym }) => <div>news list {sym}</div> }))

import { SessionLine, StockChartBlock, StockSections } from './StockPage'

const wrap = (ui) => render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{ui}</SWRConfig>)
const chartProps = { wrapClassName: 'box', stockChartProps: { height: 'var(--hub-chart-h, 240px)' } }
const tab = (name) => screen.getByRole('tab', { name })

beforeEach(() => {
  localStorage.clear()
  pane.last = null
  pane.api.frameRange.mockClear()
  market.current = { isOpen: true }
  globalThis.fetch = vi.fn(async (url) => ({
    ok: true,
    json: async () => (String(url).includes('fundamentals-full')
      ? { about: 'Designs GPUs.', sector: 'Technology', industry: 'Semiconductors' }
      : { market_cap: '$4.41T', forward_pe: 31.27, avg_vol: 198000000, week52_high: 212.19, week52_low: 86.62 }),
  }))
})

describe('the stock page chart (audit #13): range tabs under the hub chart', () => {
  it('opens on the daily chart with no range lit, and its own timeframe bar off (the tabs are the control)', () => {
    wrap(<StockChartBlock sym="NVDA" row={null} chartProps={chartProps} />)
    expect(screen.getByTestId('pane').dataset.tf).toBe('D')
    expect(screen.getByTestId('pane').dataset.tfbar).toBe('false')
    expect(screen.getAllByRole('tab')).toHaveLength(8)
    expect(screen.getAllByRole('tab').some((t) => t.getAttribute('aria-selected') === 'true')).toBe(false)
    expect(pane.last.stockChartProps.height).toBe('var(--hub-chart-h, 240px)')
  })
  it('a range on the interval already drawn reframes the loaded rows at once (no timeframe switch)', () => {
    wrap(<StockChartBlock sym="NVDA" row={null} chartProps={chartProps} />)
    fireEvent.click(tab('3 months'))
    expect(pane.api.frameRange).toHaveBeenCalledWith('3M')
    expect(screen.getByTestId('pane').dataset.tf).toBe('D')
    expect(tab('3 months').getAttribute('aria-selected')).toBe('true')
  })
  it('a range on another interval switches to it, with the range named for the switch to frame', () => {
    wrap(<StockChartBlock sym="NVDA" row={null} chartProps={chartProps} />)
    fireEvent.click(tab('1 week'))
    expect(screen.getByTestId('pane').dataset.tf).toBe('30')
    expect(pane.last.stockChartProps.rangeFrameRef.current).toMatchObject({ key: '1W', tf: '30' })
    expect(pane.api.frameRange).not.toHaveBeenCalled()
    expect(tab('1 week').getAttribute('aria-selected')).toBe('true')
  })
  it('a timeframe the member picks elsewhere leaves no range lit for a window the chart is not drawing', () => {
    wrap(<StockChartBlock sym="NVDA" row={null} chartProps={chartProps} />)
    fireEvent.click(tab('3 months'))
    act(() => { pane.last.onTfChange('W') })
    expect(screen.getAllByRole('tab').some((t) => t.getAttribute('aria-selected') === 'true')).toBe(false)
  })
})

// Lane R1 #3 (2026-12-22): the stock page remembers the member's last range on this device.
describe('the stock page remembers the last range (Lane R1 #3)', () => {
  it('a range picked is the one the next stock page opens on: its interval from the FIRST paint, its tab lit', () => {
    const first = wrap(<StockChartBlock sym="NVDA" row={null} chartProps={chartProps} />)
    fireEvent.click(tab('1 week'))
    expect(localStorage.getItem('uct.stockPage.range')).toBe('1W')
    first.unmount()
    const tfs = []
    pane.last = null
    wrap(<StockChartBlock sym="AMD" row={null} chartProps={chartProps} />)
    tfs.push(pane.last.tf)
    expect(tfs[0], 'the very first render is already on the range\'s interval (no daily chart first)').toBe('30')
    expect(tab('1 week').getAttribute('aria-selected')).toBe('true')
  })
  it('its own key: a stock page pick never moves the phone chart\'s remembered range, and a junk value opens the daily chart', () => {
    localStorage.setItem('uct.charts.mobileRange', '5Y')
    wrap(<StockChartBlock sym="NVDA" row={null} chartProps={chartProps} />)
    expect(screen.getByTestId('pane').dataset.tf, 'the phone chart\'s range is not the stock page\'s').toBe('D')
    fireEvent.click(tab('1 year'))
    expect(localStorage.getItem('uct.charts.mobileRange')).toBe('5Y')
    localStorage.setItem('uct.stockPage.range', 'BOGUS')
    pane.last = null
    wrap(<StockChartBlock sym="AMD" row={null} chartProps={chartProps} />)
    expect(pane.last.tf).toBe('D')
  })
})

describe('the session line (quoteSession, audit #8)', () => {
  it('in pre-market it carries the session price and the move from the previous close', () => {
    market.current = { isOpen: false, isPremarket: true, isExtended: false }
    wrap(<SessionLine sym="NVDA" row={{ price: 180, prev_close: 180, ext_price: 183.6, ext_fresh: true }} />)
    const line = document.querySelector('[data-stock-session]')
    expect(line.dataset.stockSession).toBe('pre')
    expect(line.textContent).toContain('Pre-market')
    expect(line.textContent).toContain('183.60')
    expect(line.textContent).toContain('+3.60 (+2.00%)')
  })
  it('in the regular session the slot is still there (nothing under it moves), but says nothing', () => {
    wrap(<SessionLine sym="NVDA" row={{ price: 180 }} />)
    const line = document.querySelector('[data-stock-session]')
    expect(line.dataset.stockSession).toBe('regular')
    expect(line.textContent.trim()).toBe('')
  })
})

describe('the stock page sections', () => {
  it('key stats from the live row and fundamentals, About, Earnings and News inline', async () => {
    wrap(<StockSections sym="NVDA" row={{ day_open: 180.1, day_high: 183.25, day_low: 179, volume: 212345678 }} />)
    expect(await screen.findByText('$4.41T')).toBeTruthy()
    const stats = screen.getByTestId('stock-key-stats')
    expect(stats.querySelector('[data-stat="open"] dd').textContent).toBe('180.10')
    expect(stats.querySelector('[data-stat="pe"] dd').textContent).toBe('31.3')
    expect(await screen.findByText('Designs GPUs.')).toBeTruthy()
    expect(screen.getByText('Technology · Semiconductors')).toBeTruthy()
    expect(screen.getByText('earnings table NVDA')).toBeTruthy()
    expect(screen.getByText('news list NVDA')).toBeTruthy()
    // the grid reads the SAME keys the Company panel reads (one cache entry each)
    const urls = globalThis.fetch.mock.calls.map(([u]) => String(u))
    expect(urls).toContain('/api/fundamentals/NVDA')
    expect(urls).toContain('/api/fundamentals-full/NVDA')
  })
  it('in a browser there is no Share or Lock Screen door (both are the phone app\'s)', () => {
    wrap(<StockSections sym="NVDA" row={null} />)
    expect(screen.queryByTestId('stock-share')).toBeNull()
    expect(screen.queryByText(/Lock Screen/)).toBeNull()
  })
})

// (2026-12-30) CoinGecko's plan wants its credit visible beside its price. The hub draws a coin's price for a finger
// (no hover), and a coin has no session, so its one-line slot under the price carries the credit: nothing moves.
describe('the session line of a coin CoinGecko prices carries its credit', () => {
  const slot = () => document.querySelector('[data-stock-session]')
  const credit = () => screen.queryByTestId('coingecko-credit')
  it('shows the credit in the slot, linked to CoinGecko, and the slot is still one element (its own height)', () => {
    wrap(<SessionLine sym="ZZZUSD" row={{ price: 0.0123, change_pct: 4, source: 'CoinGecko' }} />)
    expect(credit()).not.toBeNull()
    expect(slot().contains(credit())).toBe(true)
    expect(slot().textContent).toBe('Data provided by CoinGecko')
    expect(credit().getAttribute('href')).toBe('https://www.coingecko.com')
    expect(document.querySelectorAll('[data-stock-session]')).toHaveLength(1)
  })
  it('CONTROL: a coin another source prices, and a stock, keep the empty slot and no credit', () => {
    wrap(<SessionLine sym="BTCUSD" row={{ price: 90000, change_pct: 1, source: 'FMP' }} />)
    expect(credit()).toBeNull()
    expect(slot().textContent.trim()).toBe('')
    cleanup()
    wrap(<SessionLine sym="NVDA" row={{ price: 180 }} />)
    expect(credit()).toBeNull()
    expect(slot().textContent.trim()).toBe('')
  })
  it('CONTROL: before the price lands (no row) there is no credit', () => {
    wrap(<SessionLine sym="ZZZUSD" row={null} />)
    expect(credit()).toBeNull()
    expect(slot()).not.toBeNull()
  })
})
