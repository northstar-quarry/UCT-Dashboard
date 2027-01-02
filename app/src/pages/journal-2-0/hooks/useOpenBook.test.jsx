// What a holding stands at in the open book, at night: with one account chosen and with all of them together it is the same price.
import { renderHook } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { standAt } from '../../../testing/clock'

const w = vi.hoisted(() => ({ chosen: null, accounts: [], held: [] }))
vi.mock('./useJ2SelectedAccount', () => ({ default: () => ({ accountId: w.chosen?.id ?? null, account: w.chosen, accounts: w.accounts, isAllAccounts: !w.chosen }) }))
vi.mock('./useJ2Positions', () => ({ default: () => ({ positions: w.held, isLoading: false, error: null, failed: false, refresh: () => {} }) }))
vi.mock('./useJ2OptionStrategies', () => ({ default: () => ({ strategies: NO_OPTIONS, isLoading: false, error: null, failed: false, refresh: () => {} }) }))
vi.mock('./useJ2OptionMarks', () => ({ default: () => ({ marks: null }) }))
vi.mock('../../../hooks/useRealtimePrices', () => ({ default: () => ({ prices: PRICES, isStreaming: false }) }))
import useOpenBook from './useOpenBook'

const NO_OPTIONS = [], SETTINGS = { tradingMode: 'both', accountSize: 10_000 }
const PRICES = { AAA: { price: 102, prev_close: 100, ext_price: 103.5, ext_session: 'post_market' } }
const linked = (id, brokerBalanceSyncedAt) => ({ id, name: id, balanceSource: 'broker', brokerBalanceSyncedAt })
const READ = '2026-12-28T22:10:00Z', NOON = '2026-12-28T17:00:00Z'      // 17:10 and 12:00 in New York
const row = (o) => ({ id: 1, accountId: 'a', symbol: 'AAA', side: 'Long', shares: 10, entryPrice: 80, stopPrice: 80, entryDate: '2026-12-01', source: 'broker', brokerPrice: 102, brokerPriceSession: '2026-12-28', ...o })
const stands = () => { const { priceMap, preferBrokerMarks } = renderHook(() => useOpenBook(SETTINGS)).result.current; return [priceMap.AAA, preferBrokerMarks] }

standAt('2026-12-29T02:00:00Z')      // Monday, 21:00 in New York
beforeEach(() => { Object.assign(w, { chosen: null, accounts: [linked('a', READ), linked('b', READ), { id: 'm', name: 'By hand', balanceSource: 'manual' }], held: [row()] }) })

it('all accounts: the broker’s own price once every linked one was read after the close, as in its own account', () => {
  expect(stands()).toEqual([102, true])
  w.chosen = w.accounts[0]
  expect(stands()).toEqual([102, true])
})
it('all accounts, and one of them was last read at noon: the price of now', () => {
  w.accounts = [linked('a', READ), linked('b', NOON)]
  expect(stands()).toEqual([103.5, false])
})
it('the account was read, and its holdings on the page are still those of before', () => {
  w.chosen = w.accounts[0]
  w.held = [row({ brokerPrice: 100, brokerPriceSession: '2026-12-24' })]
  expect(stands()).toEqual([103.5, false])
})
it('only accounts kept by hand: there is no broker’s price', () => {
  w.accounts = [{ id: 'm', name: 'By hand', balanceSource: 'manual' }]
  w.held = [row({ source: 'manual', brokerPrice: null, brokerPriceSession: null })]
  expect(stands()).toEqual([103.5, false])
})
