import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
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
