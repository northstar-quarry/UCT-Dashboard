// (2026-12-24) A coin in a Multi Chart cell reads as it does on the main chart: its own name, its day change in its own
// decimals (cents wrote PEPEUSD's "0.00"), no market clock and no session switch. A stock keeps all three.
import { createRef } from 'react'
import { render, waitFor, renderHook } from '@testing-library/react'
import { vi, test, expect, beforeEach } from 'vitest'
import { SWRConfig } from 'swr'

const { row } = vi.hoisted(() => ({ row: vi.fn(() => null) }))
vi.mock('./ChartIdentityRow', () => ({ default: (p) => row(p) }))
import CellChartHeader from './CellChartHeader'
import { useCellSession } from './useCellChart'
import { mergeChartSettings } from '../chartDefaults'

let more
beforeEach(() => {
  more = {}
  row.mockClear()
  globalThis.fetch = vi.fn(async (u) => ({ ok: true, status: 200, json: async () => (String(u).includes('/crypto/pairs')
    ? { source: 'FMP', pairs: [{ symbol: 'PEPEUSD', name: 'Pepe', base: 'PEPE', quote: 'USD' }] }
    : { symbol: 'PEPEUSD', source: 'FMP', state: 'fresh', price: 0.000003612, change_pct: -2.01, prev_close: 0.000003686, ...more }) }))
})
const cs = mergeChartSettings(null)
const draw = (sym) => render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
  <CellChartHeader sym={sym} tf="5" headerCs={cs} effectiveCs={cs} onTf={() => {}} persist={() => {}} dateNavRef={createRef()} />
</SWRConfig>)
const last = () => row.mock.calls.at(-1)[0]

test("a coin's own name and change, and no clock", async () => {
  draw('PEPEUSD')
  await waitFor(() => expect(last().dayGain).toBeTruthy())
  expect(last().dayGain.abs.toFixed(last().dayGain.digits)).toBe('-0.000000074')
  expect(last().displayLabel).toContain('Pepe')
  expect(last().showClock).toBe(false)
  expect(last().showChange).toBe(true)
  expect(last().sourceNote).toBe(null)
})

test('a coin that stopped trading: when it last did, in place of the change', async () => {
  more = { state: 'stale', old: true, as_of: Math.floor(Date.now() / 1000) - 38 * 86400 - 60, change_pct: null, prev_close: null }
  draw('PEPEUSD')
  await waitFor(() => expect(last().sourceNote).toBeTruthy())
  expect(last().sourceNote.text).toBe('Last traded 38 days ago')
  expect([last().dayGain, last().showChange]).toEqual([null, false])
})

test('CONTROL: a stock keeps the stock change and the clock', () => {
  draw('NVDA')
  expect(last().dayGain).toBe(null)
  expect(last().showClock).toBe(true)
  expect(last().showChange).toBe(true)
  expect(globalThis.fetch.mock.calls.some(([u]) => String(u).includes('/crypto/'))).toBe(false)
})

test('the session switch: none for a coin, there for a stock', () => {
  const s = (sym) => renderHook(() => useCellSession({ sym, tf: '5', effectiveCs: cs, persist: () => {} })).result.current.session
  expect(s('PEPEUSD')).toBe(null)
  expect(s('NVDA')?.mode).toBe('intraday')
})
