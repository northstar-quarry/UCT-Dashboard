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
