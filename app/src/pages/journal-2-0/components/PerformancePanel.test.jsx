import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'

const drawn = vi.hoisted(() => ({ option: null }))
vi.mock('echarts-for-react', () => ({ default: ({ option }) => { drawn.option = option; return <div data-testid="echart" /> } }))

const PAYLOAD = {
  timeWeighted: 0.21,
  moneyWeighted: 0.18,
  simple: 0.20,
  dollarPnl: 1234.5,
  netDeposits: 5000,
  netWithdrawals: -1000,
  dividends: 10,
  interest: -2,
  fees: -1,
  startEquity: 10000,
  endEquity: 15000,
  estimated: false,
  equitySeries: [
    { date: '2026-05-01', value: 10000, estimated: false },
    { date: '2026-05-02', value: 15000, estimated: false },
  ],
  flows: [
    { date: '2026-05-02', type: 'deposit', amount: 5000, isExternal: true, currency: 'USD' },
    { date: '2026-05-02', type: 'dividend', amount: 10, isExternal: false, currency: 'USD' },
  ],
}

let answer
const asked = []
vi.mock('../hooks/useJ2BrokerPerformance', () => ({ default: (id, period) => { asked.push([id, period]); return answer } }))

import PerformancePanel from './PerformancePanel'

// The running year is left out of a date in words, and the dates here are of 2026.
beforeEach(() => { vi.setSystemTime(new Date('2026-12-28T17:00:00Z')) })
afterEach(() => { vi.useRealTimers() })

const BROKER = { balanceSource: 'broker' }
const open = (account = BROKER) => render(<PerformancePanel accountId="a1" account={account} />)
const figures = () => Object.fromEntries([...document.querySelectorAll('dl > div')].map((d) => [d.querySelector('dt').textContent, d.querySelector('dd')]))
const words = () => Object.fromEntries(Object.entries(figures()).map(([k, dd]) => [k, dd.textContent]))
const choose = (menu, from, to) => {
  fireEvent.click(screen.getByRole('button', { name: `${menu}: ${from}` }))
  fireEvent.click(screen.getByRole('option', { name: to }))
}

describe('PerformancePanel', () => {
  beforeEach(() => {
    localStorage.clear()
    asked.length = 0
    answer = { data: PAYLOAD, isLoading: false, error: null, refresh: vi.fn() }
  })

  it('leads with the time-weighted return, with the result in dollars beside it, masked in privacy mode', () => {
    open()
    expect(words()).toEqual({ 'Return, all time': '+21.0%', Result: '+$1,234.50' })
    expect(figures()['Return, all time']).toHaveAttribute('data-lead')
    expect(figures().Result).toHaveAttribute('data-private')
    expect(figures()['Return, all time']).not.toHaveAttribute('data-private')
  })

  it('another way to count the return leads instead, and is remembered', () => {
    open().unmount()
    open()
    choose('Return', 'Time-weighted', 'Money-weighted')
    expect(words()['Return, all time']).toBe('+18.0%')
    choose('Return', 'Money-weighted', 'In dollars')
    expect(words()).toEqual({ 'Result, all time': '+$1,234.50' })
    expect(figures()['Result, all time']).toHaveAttribute('data-private')
    expect(localStorage.getItem('j2_perf_metric')).toBe('dollar')
  })

  it('another period is asked for and named beside the figure', () => {
    open()
    expect(asked.at(-1)).toEqual(['a1', 'ALL'])
    choose('Period', 'All time', '3 months')
    expect(asked.at(-1)).toEqual(['a1', '3M'])
    expect(words()).toHaveProperty('Return, 3 months')
  })

  it('a broker that has not reported a value yet: that is said, not a dash over an empty chart', () => {
    answer = { ...answer, data: { ...PAYLOAD, timeWeighted: null, moneyWeighted: null, simple: null, dollarPnl: null, equitySeries: [] } }
    open()
    expect(screen.getByText('Your broker has not reported a value in this period.')).toBeInTheDocument()
    expect(screen.queryByTestId('echart')).toBeNull()
    expect(words()).toEqual({})
    expect(screen.getByRole('button', { name: 'Deposits, dividends and fees' })).toBeInTheDocument()      // money may have come in before the first value
  })

  it('and what the account has today is there all the same: that is not of the period', () => {
    answer = { ...answer, data: { ...PAYLOAD, timeWeighted: null, moneyWeighted: null, simple: null, dollarPnl: null, equitySeries: [] } }
    open({ ...BROKER, brokerCash: -12053.04, brokerBuyingPower: 9470.11 })
    expect(screen.getByText('Your broker has not reported a value in this period.')).toBeInTheDocument()
    expect(words()).toEqual({ 'Buying power': '$9,470.11', 'Margin used': '$12,053.04' })
  })

  it('what the broker booked is behind one row, and opening it is remembered', () => {
    const { unmount } = open()
    const row = () => screen.getByRole('button', { name: 'Deposits, dividends and fees' })
    expect(row()).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('Net deposits')).toBeNull()
    fireEvent.click(row())
    expect(words()).toMatchObject({ 'Net deposits': '$5,000.00', 'Net withdrawals': '$1,000.00', Dividends: '$10.00', Interest: '-$2.00', Fees: '-$1.00' })
    const table = screen.getByRole('table', { name: '2 transactions' })
    expect(within(table).getAllByRole('row').slice(1).map((r) => r.textContent)).toEqual(['DepositMay 2+$5,000.00', 'DividendMay 2+$10.00'])
    unmount()
    open()
    expect(row()).toHaveAttribute('aria-expanded', 'true')
  })

  it('marks money that came in or went out on the line, and not what is part of the result', () => {
    open()
    const marks = drawn.option.series[0].markPoint.data
    expect(marks).toHaveLength(1)
    expect(marks[0]).toMatchObject({ xAxis: '2026-05-02', yAxis: 15000, symbolRotate: 0 })
  })

  it('shows buying power and margin used from the account, only where the broker gives them', () => {
    const { unmount } = open({ ...BROKER, brokerCash: -12053.04, brokerBuyingPower: 9470.11 })
    expect(words()).toMatchObject({ 'Margin used': '$12,053.04', 'Buying power': '$9,470.11' })  // margin = -cash
    for (const name of ['Margin used', 'Buying power']) expect(figures()[name]).toHaveAttribute('data-private')
    unmount()
    open()
    expect(words()).not.toHaveProperty('Buying power')
  })

  it('says it where part of the history is estimated', () => {
    answer.data = { ...PAYLOAD, estimated: true }
    open()
    expect(screen.getByText('Some of the history is estimated')).toBeInTheDocument()
  })

  it('while it loads and when it did not load there is no figure', () => {
    answer = { data: undefined, isLoading: true, error: null, refresh: vi.fn() }
    const { unmount } = open()
    expect(screen.getByRole('status')).toHaveTextContent('Loading')
    expect(document.querySelector('dl')).toBeNull()
    unmount()
    answer = { data: undefined, isLoading: false, error: new Error('500'), refresh: vi.fn() }
    open()
    expect(screen.getByText("Couldn't load your account balance.")).toBeInTheDocument()
    expect(document.querySelector('dl')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(answer.refresh).toHaveBeenCalledTimes(1)
  })
})
