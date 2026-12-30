// An option among the open positions, and how much of the book has a stop.
import { describe, expect, it } from 'vitest'
import { countStops, optionToRow } from './openBook'

const leg = (side, contractType, strike, more) => ({ legIndex: 0, side, contractType, strike, expiration: '2099-10-16', qty: 2, entryPrice: 2, ...more })
const CALL = { id: 'o1', underlying: 'CRWV', strategyType: 'long_call', netEntry: 400, brokerCurrentValue: 600, entryDate: '2026-09-01', legs: [leg('buy', 'call', 110)] }
const SPREAD = { id: 'o2', underlying: 'SPY', strategyType: 'bull_put_spread', netEntry: -180, brokerCurrentValue: -60, entryDate: '2026-09-01', legs: [leg('sell', 'put', 500, { entryPrice: 3 }), leg('buy', 'put', 495, { legIndex: 1, entryPrice: 2.1 })] }

describe('an option as a row', () => {
  it('a single option: its own name, contracts, the price of one', () => {
    expect(optionToRow(CALL, null)).toMatchObject({ id: 'o1', isOption: true, side: 'Long call', sideKind: 'long', shares: 2, entryPrice: 2, optCurrent: 3, optMarketValue: 600, optPnlDollar: 200, optPnlPercent: 0.5 })
  })
  it('a spread sold for a credit: what it was sold for, and it makes money as it gets cheaper', () => {
    const row = optionToRow(SPREAD, null)
    expect(row).toMatchObject({ side: 'Short', sideKind: 'short', shares: 2, entryPrice: 0.9, optCurrent: 0.3, optPnlDollar: 120 })
    expect(row.optPnlPercent).toBeCloseTo(120 / 180)
    expect(row.symbol).toMatch(/^SPY/)
  })
  it("the live price goes before the one from the broker's last sync", () => {
    expect(optionToRow(CALL, { o1: { currentValue: 700 } })).toMatchObject({ optMarketValue: 700, optPnlDollar: 300 })
  })
  it('without any price there is no result, not a loss of everything', () => {
    expect(optionToRow({ ...CALL, brokerCurrentValue: null }, null)).toMatchObject({ optCurrent: null, optMarketValue: null, optPnlDollar: null, optPnlPercent: null })
  })
})

it('stops: one of 0 is none', () => {
  const p = (stopPrice, more) => ({ side: 'Long', entryPrice: 100, stopPrice, ...more })
  expect(countStops([p(95), p(0), p(null)])).toEqual({ with: 1, without: 2 })
  expect(countStops([])).toEqual({ with: 0, without: 0 })
})
