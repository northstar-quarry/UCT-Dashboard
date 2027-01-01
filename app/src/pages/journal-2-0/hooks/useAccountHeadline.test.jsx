// What the chosen broker account is worth (useAccountHeadline.js): its own book and its own history, whatever else is connected.
import { renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ account: null, accounts: [], asked: [], ends: {} }))
vi.mock('./useJ2SelectedAccount', () => ({ default: () => ({ account: h.account, accounts: h.accounts }) }))
vi.mock('./useJ2BrokerPerformance', () => ({ default: (id, period, opts) => { h.asked.push([id, period, opts]); return { data: id ? { endEquity: h.ends[id] } : undefined } } }))
import useAccountHeadline from './useAccountHeadline'

const broker = (id, equity, cash) => ({ id, name: id, balanceSource: 'broker', brokerTotalEquity: equity, brokerCash: cash, brokerBuyingPower: cash })
const held = [{ id: 'p1', symbol: 'NVDA', side: 'Long', shares: 10, entryPrice: 90, entryDate: '2026-12-01', source: 'broker', brokerPrice: 100 }]
const book = { held, heldOptions: [], prices: { NVDA: { price: 101, prev_close: 100 } }, optionMarks: {}, preferBrokerMarks: false }
const headline = (over) => renderHook(() => useAccountHeadline({ ...book, ...over })).result.current

beforeEach(() => { h.asked = []; h.ends = { rh: 10_000, fid: 50_000 }; h.accounts = [broker('rh', 10_000, 9_000), broker('fid', 50_000, 50_000)] })

describe('the account\'s value', () => {
  it('with two brokers connected it is the chosen account\'s, never both together', () => {
    h.account = h.accounts[0]
    const got = headline()
    expect(h.asked).toEqual([['rh', '1W', undefined]])          // its own history, so the chart behind it starts from the same number
    expect(got.headline.value).toBeCloseTo(9_000 + 10 * 101, 2)
    expect(got.headline.today).toBeCloseTo(10, 2)
  })
  it('without prices it is what the broker said last for that account', () => {
    h.account = h.accounts[1]
    expect(headline({ held: [], prices: {} }).headline.value).toBeCloseTo(50_000, 2)
  })
  // The value leaves out what was typed in there or moved there from another broker. After the close "today" and "after hours" counted it.
  it('after the close the day counts only what this broker sent, as the value does', () => {
    h.account = h.accounts[0]
    const prices = { NVDA: { price: 103, prev_close: 100, day_close: 101, ext_price: 103, ext_session: 'post_market' } }
    const moved = [{ ...held[0], id: 'p2', shares: 500, source: 'moved' }, { ...held[0], id: 'p3', shares: 500, source: null }]
    const heldOptions = [{ id: 'o1', source: 'moved', netEntry: 600, brokerCurrentValue: null, entryDate: '2026-12-01' }]
    const optionMarks = { o1: { currentValue: 90_000, prevCloseValue: 600 } }
    const alone = headline({ prices }).headline
    expect(headline({ prices, held: [...held, ...moved], heldOptions, optionMarks }).headline).toEqual(alone)
    expect([alone.today, alone.after.dollar]).toEqual([10, 20])
  })
  it('an account kept by hand, and all accounts together, have none, and ask for nothing', () => {
    for (const account of [{ id: 'm', name: 'By hand', balanceSource: 'manual' }, null]) {
      h.account = account
      expect(headline()).toMatchObject({ headline: null, live: null })
    }
    expect(h.asked.every(([id]) => id === null)).toBe(true)
  })
})
