// Today's curve of a broker account is put together from the holdings' own bars. One holding that could not be read would be
// drawn flat all session, so then there is no curve, the holding is named, and Try again reads the bars once more (2026-12-28).
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { standAt } from '../../../testing/clock'
import useIntradayEquityCurve from './useIntradayEquityCurve'

standAt('2026-12-28T17:00:00Z')
const bar = (iso, c) => ({ t: Date.parse(iso) / 1000, o: c, h: c, l: c, c, v: 1 })
const BARS = [bar('2026-12-24T17:30:00Z', 90), bar('2026-12-28T14:35:00Z', 101), bar('2026-12-28T14:40:00Z', 103)]
const POSITIONS = [{ symbol: 'AAA', shares: 10 }, { symbol: 'BBB', shares: 5 }]
const PRICES = { AAA: { prev_close: 100 }, BBB: { prev_close: 100 } }
let broken
const reads = () => globalThis.fetch.mock.calls.map(([u]) => /bars\/(\w+)/.exec(u)[1])

beforeEach(() => {
  broken = new Set()
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => (broken.has(/bars\/(\w+)/.exec(url)[1])
    ? { ok: false, status: 503 } : { ok: true, json: async () => ({ bars: BARS }) }))
})
afterEach(() => { vi.restoreAllMocks() })
const curve = (enabled = true) => renderHook(() => useIntradayEquityCurve({ positions: POSITIONS, prices: PRICES, cash: 1000, enabled }))

it('draws the day from every holding, and asks for nothing until it is wanted', async () => {
  curve(false)
  expect(reads()).toEqual([])
  const { result } = curve()
  await waitFor(() => expect(result.current.loading).toBe(false))
  expect(reads()).toEqual(['AAA', 'BBB'])
  expect(result.current.failedSymbols).toEqual([])
  expect(result.current.series.at(-1)).toMatchObject({ value: 1000 + 15 * 103 })
})

it.each([
  ['after midnight', '2026-12-29T06:00:00Z'], ['in the evening', '2026-12-29T00:30:00Z'],
])('the line stays the session’s %s', async (_, now) => {
  vi.setSystemTime(new Date(now))
  const { result } = curve()
  await waitFor(() => expect(result.current.series).not.toBeNull())
  expect(result.current.series.at(-1).value).toBe(1000 + 15 * 103)
})

it.each([['on Christmas Day', '2026-12-25T17:00:00Z'], ['on Sunday', '2026-12-27T17:00:00Z'], ['on Monday at 3:59', '2026-12-28T08:59:00Z']])('%s it is the line of December 24', async (_, now) => {
  vi.setSystemTime(new Date(now))
  const { result } = curve()
  await waitFor(() => expect(result.current.series).not.toBeNull())
  expect(result.current.series.at(-1).value).toBe(1000 + 15 * 90)
})

it('a stock without a trade yet stands at its last close, and one without a known close is not drawn at nothing', async () => {
  const quiet = { price: 98, day_close: 98, prev_close: 80, change_pct: 22.5, market_closed: true, session_close_at: Date.parse('2026-12-24T18:00:00Z') / 1000 }
  globalThis.fetch.mockImplementation(async (url) => ({ ok: true, json: async () => ({ bars: url.includes('AAA') ? BARS : [] }) }))
  const line = async (row) => {
    const { result } = renderHook(() => useIntradayEquityCurve({ positions: POSITIONS, prices: { AAA: { prev_close: 100 }, BBB: row }, cash: 1000, enabled: true }))
    await waitFor(() => expect(result.current.series).not.toBeNull())
    return result.current.series.at(-1).value
  }
  expect(await line(quiet)).toBe(1000 + 10 * 103 + 5 * 98)
  expect(await line({ price: 110, prev_close: 0, change_pct: 10 })).toBeCloseTo(1000 + 10 * 103 + 5 * 100, 6)
})

it('a holding that could not be read: no curve, its name, and Try again reads the bars once more', async () => {
  broken.add('BBB')
  const { result } = curve()
  await waitFor(() => expect(result.current.failedSymbols).toEqual(['BBB']))
  expect(result.current.series).toBeNull()

  act(() => { result.current.retry() })                                  // still down
  await waitFor(() => expect(reads()).toHaveLength(4))
  expect(result.current.series).toBeNull()

  broken.clear()
  act(() => { result.current.retry() })
  await waitFor(() => expect(result.current.series).not.toBeNull())
  expect(result.current.failedSymbols).toEqual([])
  expect(reads()).toHaveLength(6)
})
