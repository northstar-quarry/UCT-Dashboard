import { describe, it, expect } from 'vitest'
import { yourPositionModel, statsModel, analystModel, fmtVolume } from './positionDetail'
import { buildEquityRows } from './holdingsRows'
import { combinePositions } from '../components/position/PositionDetailPage'
import { standAt } from '../../../testing/clock'

const TODAY = '2026-07-02'

describe('yourPositionModel', () => {
  const long = { id: 1, symbol: 'AAPL', side: 'Long', shares: 10, entryPrice: 100, entryDate: '2026-06-01' }
  const snap = { price: 110, change_pct: 2, prev_close: 107.84 }

  it('computes the six RH Your position figures (long)', () => {
    const m = yourPositionModel(long, snap, 5500, TODAY)
    expect(m.shares).toBe(10)
    expect(m.marketValue).toBe(1100)
    expect(m.avgCost).toBe(100)
    expect(m.diversityPct).toBeCloseTo(0.2)               // 1100 / 5500
    expect(m.todayDollar).toBeCloseTo(10 * (110 - 107.84))
    expect(m.totalReturnDollar).toBe(100)
    expect(m.totalReturnPct).toBeCloseTo(0.1)
  })

  it('short: today and total return sign-flip; market value stays positive', () => {
    const short = { id: 2, symbol: 'TSLA', side: 'Short', shares: 5, entryPrice: 200, entryDate: '2026-06-01' }
    const m = yourPositionModel(short, { price: 190, change_pct: -1, prev_close: 191.92 }, null, TODAY)
    expect(m.marketValue).toBe(950)
    expect(m.todayDollar).toBeCloseTo(9.6)                 // -5 × (190 − 191.92)
    expect(m.totalReturnDollar).toBe(50)                   // (200 − 190) × 5
    expect(m.diversityPct).toBeNull()                      // no netLiq
  })

  it('same-day entry measures today from the fill', () => {
    const p = { id: 3, symbol: 'NVDA', side: 'Long', shares: 2, entryPrice: 150, entryDate: TODAY }
    const m = yourPositionModel(p, { price: 155, change_pct: 4 }, null, TODAY)
    expect(m.todayDollar).toBeCloseTo(10)
  })

  it('same-day rule fires with FULL ISO timestamps (the real API shape)', () => {
    const p = { id: 3, symbol: 'NVDA', side: 'Long', shares: 2, entryPrice: 150, entryDate: `${TODAY}T13:05:00+00:00` }
    const m = yourPositionModel(p, { price: 155, change_pct: 4 }, null, TODAY)
    expect(m.todayDollar).toBeCloseTo(10)
  })

  it('null position → null', () => {
    expect(yourPositionModel(null, snap, 1000, TODAY)).toBeNull()
  })
})

describe('a position bought in several goes', () => {
  // ten shares for a month, ten more today at 108; yesterday's close was 103
  const lots = [{ shares: 10, entryPrice: 80, entryDate: '2026-06-01' }, { shares: 10, entryPrice: 108, entryDate: TODAY }]
  const of = (side) => yourPositionModel({ id: 1, symbol: 'AAPL', side, shares: 20, entryPrice: 94, entryDate: '2026-06-01', lots }, { price: 110, prev_close: 103 }, 5500, TODAY)
  it('each counts from its own start, as in the list', () => {
    expect(of('Long').todayDollar).toBe(70 + 20)
    expect(of('Short').todayDollar).toBe(-70 - 20)
    expect(of('Long').todayPct).toBeCloseTo(90 / (1030 + 1080), 10)
    expect(of('Long').totalReturnDollar).toBeCloseTo(20 * (110 - 94), 10)
  })
})

describe('with all accounts together it is the sum of its rows in the list, in the evening too', () => {
  standAt('2026-12-29T02:00:00Z')
  const snap = { price: 102, prev_close: 100, change_pct: 2, ext_price: 103.5, ext_session: 'post_market', day_close: 102 }
  const typed = (o) => ({ id: 2, symbol: 'AAA', side: 'Long', shares: 10, entryPrice: 80, entryDate: '2026-12-01T15:00:00Z', source: 'manual', ...o })
  const linked = (o) => typed({ id: 1, source: 'broker', brokerPrice: 102, brokerPricePrev: 100, brokerPriceSession: '2026-12-28', brokerPrevSession: '2026-12-24', ...o })
  it.each([
    ['a linked account and one kept by hand', [linked(), typed()], true, [2055, 455, 55]],
    ['the one kept by hand first', [typed(), linked()], true, [2055, 455, 55]],
    ['two linked ones whose brokers sent different prices', [linked(), linked({ id: 2, brokerPrice: 101.9, brokerPricePrev: 99.9 })], true, [2039, 439, 40]],
    ['two shorts', [linked({ side: 'Short' }), typed({ side: 'Short' })], true, [2055, -455, -55]],
    ['at the prices of our feed', [linked(), typed()], false, [2070, 470, 70]],
    ['one alone', [linked()], true, [1020, 220, 20]],
  ])('%s', (_what, lots, preferBroker, figures) => {
    const rows = buildEquityRows(lots, { AAA: snap }, '2026-12-28', preferBroker)
    const its = yourPositionModel(combinePositions(lots)[0], snap, 10_000, '2026-12-28', preferBroker)
    const keys = ['marketValue', 'totalReturnDollar', 'todayDollar'], cents = (x) => Math.round(x * 100) / 100
    expect(keys.map((k) => cents(rows.reduce((sum, row) => sum + row[k], 0)))).toEqual(figures)
    expect(keys.map((k) => cents(its[k]))).toEqual(figures)
  })
  it('a stock that only the broker has a price for stands at that one in both', () => {
    expect(yourPositionModel(combinePositions([linked(), typed()])[0], null, 10_000, '2026-12-28', true).marketValue).toBe(2040)
  })
})

describe('statsModel', () => {
  const metrics = {
    market_cap: '$3.30T', pe_forward: 28.5, div_yield_pct: 0.5,
    week52_high: 260, week52_low: 164,
  }
  const bars = [
    { t: 1, o: 100, h: 105, l: 99, c: 104, v: 1_000_000 },
    { t: 2, o: 104, h: 111, l: 103, c: 110, v: 2_000_000 },
  ]

  it('produces the closed RH stats list in order', () => {
    const rows = statsModel(metrics, bars)
    expect(rows.map((r) => r.label)).toEqual([
      'Market cap', 'P/E ratio', 'Div yield', 'Average volume',
      'High today', 'Low today', 'Open', 'Volume',
      '52wk high', '52wk low',
    ])
    const by = Object.fromEntries(rows.map((r) => [r.label, r.value]))
    expect(by['Market cap']).toBe('$3.30T')
    expect(by['High today']).toBe('$111.00')
    expect(by.Open).toBe('$104.00')
    expect(by.Volume).toBe('2.00M')
    expect(by['Average volume']).toBe('1.50M')                 // mean of 1M + 2M
    expect(by['52wk high']).toBe('$260.00')
  })

  // Until 2027-01-01 "High today" was the day before's until the day's own bar came, at 9:31 and for a quiet stock much later.
  it('the day is the price row\'s, the newest bar only where there is none', () => {
    const day = (live) => statsModel(metrics, bars, live).filter((r) => /today|^Open$|^Volume$/.test(r.label)).map((r) => r.value)
    const row = { price: 112, day_open: 108.5, day_high: 112.25, day_low: 108, volume: 310_000 }
    expect(day(row)).toEqual(['$112.25', '$108.00', '$108.50', '310.00K'])
    expect(day({ ...row, day_open: 0, day_high: 0, day_low: 0, volume: 0 })).toEqual(['—', '—', '—', '—'])      // 4:00 to 9:30: nothing yet
    expect(day(null)).toEqual(['$111.00', '$103.00', '$104.00', '2.00M'])
    expect(day({ price: 112 })).toEqual(['$111.00', '$103.00', '$104.00', '2.00M'])                            // a coin's row has no such fields
    expect(statsModel(metrics, bars, row).find((r) => r.label === 'Average volume').value).toBe('1.50M')
  })

  it('missing feeds render as dashes, never crash', () => {
    const rows = statsModel({}, [])
    expect(rows).toHaveLength(10)
    expect(rows.every((r) => r.value === '—')).toBe(true)
  })
})

describe('analystModel', () => {
  it('buckets per RH: Buy=strongBuy+buy, Sell=sell+strongSell', () => {
    const m = analystModel({
      consensus: { strongBuy: 12, buy: 8, hold: 5, sell: 3, strongSell: 2, total: 30, label: 'Buy' },
    })
    expect(m.total).toBe(30)
    expect(m.buyPct).toBeCloseTo(20 / 30)
    expect(m.holdPct).toBeCloseTo(5 / 30)
    expect(m.sellPct).toBeCloseTo(5 / 30)
    expect(m.label).toBe('Buy')
  })

  it('null/empty consensus → null', () => {
    expect(analystModel(null)).toBeNull()
    expect(analystModel({ consensus: null })).toBeNull()
    expect(analystModel({ consensus: { total: 0 } })).toBeNull()
  })
})

describe('fmtVolume', () => {
  it('formats K/M/B', () => {
    expect(fmtVolume(950)).toBe('950')
    expect(fmtVolume(12_500)).toBe('12.50K')
    expect(fmtVolume(2_000_000)).toBe('2.00M')
    expect(fmtVolume(3_100_000_000)).toBe('3.10B')
    expect(fmtVolume(null)).toBe('—')
  })
})
