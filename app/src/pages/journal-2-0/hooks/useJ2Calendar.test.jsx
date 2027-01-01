import { renderHook, waitFor } from '@testing-library/react'
import { describe, it, expect, vi } from 'vitest'
import { SWRConfig } from 'swr'
import useJ2Calendar from './useJ2Calendar'

// SWR dedupes globally; wrap to isolate the cache per test.
const wrapper = ({ children }) => (
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{children}</SWRConfig>
)

describe('useJ2Calendar basis', () => {
  it('includes basis in the request URL when provided', async () => {
    const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({ days: [], totals: null, basis: 'account' }),
    })
    renderHook(
      () => useJ2Calendar({ view: 'month', year: 2026, month: 6, basis: 'account' }),
      { wrapper },
    )
    await waitFor(() => expect(fetchSpy).toHaveBeenCalled())
    expect(fetchSpy.mock.calls[0][0]).toContain('basis=account')
    fetchSpy.mockRestore()
  })

  it('omits basis from the request URL when not provided', async () => {
    const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({ days: [], totals: null, basis: 'closed' }),
    })
    renderHook(
      () => useJ2Calendar({ view: 'month', year: 2026, month: 6 }),
      { wrapper },
    )
    await waitFor(() => expect(fetchSpy).toHaveBeenCalled())
    expect(fetchSpy.mock.calls[0][0]).not.toContain('basis=')
    fetchSpy.mockRestore()
  })
})

// The server's weeks start on Monday, the calendar's on Sunday: a week is read from the one or two months it is in.
describe('useJ2Calendar: a week', () => {
  const line = (date, over = {}) => ({ date, pnlDollar: 100, rSum: 1, tradeCount: 1, winners: 1, losers: 0, pnlPercent: 0.001, ...over })
  const MONTHS = {
    12: { days: [line('2026-12-26'), line('2026-12-27', { pnlDollar: -40, winners: 0, losers: 1, rSum: -0.5 }), line('2026-12-31')], totals: { tradeCount: 3 }, basis: 'closed' },
    1: { days: [line('2027-01-02', { tradeCount: 2, winners: 2 }), line('2027-01-03')], totals: { tradeCount: 3 }, basis: 'closed' },
  }
  const serve = (answer) => vi.spyOn(global, 'fetch').mockImplementation(async (url) => answer(Number(/[?&]month=(\d+)/.exec(url)?.[1])))
  const good = (m) => ({ ok: true, json: async () => MONTHS[m] })
  const read = (year, week) => renderHook(() => useJ2Calendar({ view: 'week', year, week }), { wrapper })

  it('has its seven days and their sums, over the turn of a year', async () => {
    const spy = serve(good)
    const { result } = read(2026, 53)                         // Dec 27, 2026 to Jan 2, 2027
    await waitFor(() => expect(result.current.totals).not.toBeNull())
    expect(result.current.days.map((d) => d.date)).toEqual(['2026-12-27', '2026-12-31', '2027-01-02'])
    expect(result.current.totals).toEqual({ netPnlDollar: 160, tradeCount: 4, winners: 3, losers: 1, winRate: 0.75, rSum: 1.5 })
    expect(spy.mock.calls.map((c) => c[0])).toEqual(['/api/j2/calendar?view=month&year=2026&month=12', '/api/j2/calendar?view=month&year=2027&month=1'])
    spy.mockRestore()
  })
  it('on the account’s balance a trade closed on a day without one still counts, as in the month', async () => {
    const months = {
      12: { basis: 'account', days: [line('2026-12-28', { pnlDollar: 250, tradeCount: 1 })],
        closedDays: [{ date: '2026-12-26', tradeCount: 5, winners: 5, losers: 0, rSum: 9 }, { date: '2026-12-28', tradeCount: 1, winners: 1, losers: 0, rSum: 1 }, { date: '2026-12-30', tradeCount: 2, winners: 0, losers: 2, rSum: -1.5 }] },
      1: { basis: 'account', days: [], closedDays: [{ date: '2027-01-01', tradeCount: 1, winners: 1, losers: 0, rSum: 2 }] },
    }
    const spy = serve((m) => ({ ok: true, json: async () => months[m] }))
    const { result } = read(2026, 53)
    await waitFor(() => expect(result.current.totals).not.toBeNull())
    expect(result.current.days.map((d) => d.date)).toEqual(['2026-12-28'])
    expect(result.current.totals).toEqual({ netPnlDollar: 250, tradeCount: 4, winners: 2, losers: 2, winRate: 0.5, rSum: 1.5 })
    spy.mockRestore()
  })
  // Until 2026-12-31 a week of trades without a stop said "0R", as if they had come out even.
  it.each([
    ['none when not one of its trades had an R', [null, null], null],
    ['that of the day that has one', [null, -0.5], -0.5],
    ['0 when it came out even', [1, -1], 0],
  ])('has the R of its trades: %s', async (_name, [a, b], rSum) => {
    const spy = serve(() => ({ ok: true, json: async () => ({ days: [line('2026-12-22', { rSum: a }), line('2026-12-23', { rSum: b })], totals: {}, basis: 'closed' }) }))
    const { result } = read(2026, 52)
    await waitFor(() => expect(result.current.totals).not.toBeNull())
    expect(result.current.totals).toMatchObject({ tradeCount: 2, netPnlDollar: 200, rSum })
    spy.mockRestore()
  })
  it('a week without a trade has an R of 0, also with a balance to every day', async () => {
    const spy = serve(() => ({ ok: true, json: async () => ({ days: [line('2026-12-22', { rSum: 0, tradeCount: 0, winners: 0 })], closedDays: [], totals: {}, basis: 'account' }) }))
    const { result } = read(2026, 52)
    await waitFor(() => expect(result.current.totals).toMatchObject({ tradeCount: 0, rSum: 0 }))
    spy.mockRestore()
  })
  it('asks for one month when the week is in one', async () => {
    const spy = serve(good)
    const { result } = read(2026, 52)
    await waitFor(() => expect(result.current.days.map((d) => d.date)).toEqual(['2026-12-26']))
    expect(spy).toHaveBeenCalledTimes(1)
    spy.mockRestore()
  })
  it('is not half read: when one of its months failed there are no figures', async () => {
    const spy = serve((m) => (m === 1 ? { ok: false, status: 500 } : good(m)))
    const { result } = read(2026, 53)
    await waitFor(() => expect(result.current.failed).toBe(true))
    expect([result.current.days, result.current.totals]).toEqual([[], null])
    spy.mockRestore()
  })
})

describe('useJ2Calendar: the days with a note', () => {
  const NOTED = { 12: ['2026-12-19', '2026-12-27', '2026-12-31'], 1: ['2027-01-02', '2027-01-09'] }
  const serve = (answer) => vi.spyOn(global, 'fetch').mockImplementation(async (url) => answer(Number(/[?&]month=(\d+)/.exec(url)?.[1])))
  const good = (m) => ({ ok: true, json: async () => ({ days: [], totals: { tradeCount: 0 }, basis: 'closed', notedDays: NOTED[m] }) })
  const read = (period) => renderHook(() => useJ2Calendar(period), { wrapper })

  it('are said for a day without a trade too; none before they are read or when they cannot be', async () => {
    const spy = serve(good)
    const { result } = read({ view: 'month', year: 2026, month: 12 })
    expect(result.current.noted.size).toBe(0)
    await waitFor(() => expect([...result.current.noted]).toEqual(NOTED[12]))
    spy.mockImplementation(async () => ({ ok: false, status: 500 }))
    const failed = read({ view: 'month', year: 2026, month: 11 })
    await waitFor(() => expect(failed.result.current.failed).toBe(true))
    expect(failed.result.current.noted.size).toBe(0)
    spy.mockRestore()
  })
  it('of a week are its own, out of both months it is in', async () => {
    const spy = serve(good)
    const { result } = read({ view: 'week', year: 2026, week: 53 })      // Dec 27, 2026 to Jan 2, 2027
    await waitFor(() => expect([...result.current.noted]).toEqual(['2026-12-27', '2026-12-31', '2027-01-02']))
    spy.mockRestore()
  })
})
