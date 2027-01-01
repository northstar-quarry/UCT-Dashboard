// The faults found, as the widget draws them. Every `expect` is what should stand there: a red test is a proven fault.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { books, ny, out, stockRow, typed } from './world.js'
import { calendar, overview } from './views.jsx'
afterEach(() => vi.useRealTimers())
const clock = (day, hm) => { const now = ny(day, hm); vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true }); vi.setSystemTime(now); return now }
const broker = (cash, v = cash) => ({ id: 'b', name: 'B', balanceSource: 'broker', brokerCash: cash, brokerTotalEquity: v })
const C = { '2026-12-16': 57, '2026-12-17': 58, '2026-12-18': 61, '2026-12-21': 62 }
const hero = (b, k) => overview(b, k).hero

describe('1. a coin sold in the evening', () => {
  it('1 BTCUSD bought in March at 300, Thursday 21:00 at 960, its day began at 950', () => {
    const now = clock('2026-12-17', '21:00'), prices = { BTCUSD: { price: 960, prev_close: 950, change_pct: 1.05, asset_class: 'crypto', market_session: 'regular' } }
    const p = { id: 'p', accountId: 'm', symbol: 'BTCUSD', side: 'Long', shares: 1, entryPrice: 300, entryDate: '2026-03-10T00:00:00Z', source: 'manual' }
    const held = books(now, { accounts: [typed], positions: [p], prices })
    const sold = books(now, { accounts: [typed], trades: [{ ...p, id: 't', exitPrice: 960, exitDate: '2026-12-17T00:00:00Z', pnlDollar: 660, pnlDollarNet: 660 }], prices })
    out('PROOF 1 held', hero(held, 'n'), '| sold: new', hero(sold, 'n'), '| mid', hero(sold, 'm'), '| old', hero(sold, 'o'), '| value', overview(sold, 'n').value)
    expect(hero(sold, 'n')).toBe(hero(held, 'n'))
  })
})

describe('2. a stock sold before its first trade of the day', () => {
  const p = { id: 'p', accountId: 'm', symbol: 'BBB', side: 'Long', shares: 10, entryPrice: 50, entryDate: '2026-12-01T00:00:00Z', source: 'manual' }
  it('by hand: Monday 8:00, closed at the last price', () => {
    const now = clock('2026-12-21', '08:00'), prices = { BBB: stockRow(now, C) }
    const held = books(now, { accounts: [typed], positions: [p], prices })
    const sold = books(now, { accounts: [typed], trades: [{ ...p, id: 't', exitPrice: 61, exitDate: '2026-12-21T00:00:00Z', pnlDollar: 110, pnlDollarNet: 110 }], prices })
    out('PROOF 2 by hand, held: new', hero(held, 'n'), 'mid', hero(held, 'm'), '| sold: new', hero(sold, 'n'), '| mid', hero(sold, 'm'), '| old', hero(sold, 'o'))
    expect(hero(sold, 'n')).toBe(hero(held, 'n'))
  })
  it('a broker account: sold at 2:00 in the night at 61.50, seen at 8:00 before the first trade and after it', () => {
    const now = clock('2026-12-21', '08:00'), t = { ...p, id: 't', accountId: 'b', source: 'broker', exitPrice: 61.5, exitDate: ny('2026-12-21', '02:00').toISOString(), pnlDollar: 115, pnlDollarNet: 115 }
    const quiet = books(now, { accounts: [broker(1615)], trades: [t], prices: { BBB: stockRow(now, C) } }), traded = books(now, { accounts: [broker(1615)], trades: [t], prices: { BBB: stockRow(now, C, 61.5) } })
    out('PROOF 2 broker, no trade yet: new', hero(quiet, 'n'), '| old', hero(quiet, 'o'), '| after the first trade: new', hero(traded, 'n'))
    expect(hero(quiet, 'n')).toBe(hero(traded, 'n'))
  })
})

describe('3. a stock with two share classes', () => {
  const late = { price: 495, prev_close: 0, change_pct: 0, day_close: 495, ext_session: null, market_closed: true, session_close_at: null }
  const p = { id: 'p', accountId: 'b', symbol: 'BRK-B', side: 'Long', shares: 10, entryPrice: 450, entryDate: '2026-01-12T15:00:00Z', source: 'broker' }
  const perf = { b: { equitySeries: [{ date: '2026-12-17', value: 9900 }, { date: '2026-12-19', value: 9950 }], flows: [] } }
  it('sold on Friday (495, the day before 490), seen on Saturday', () => {
    const now = clock('2026-12-19', '12:00')
    const sold = books(now, { accounts: [broker(9950)], trades: [{ ...p, id: 't', exitPrice: 495, exitDate: ny('2026-12-18', '11:00').toISOString(), pnlDollar: 450, pnlDollarNet: 450 }], prices: { 'BRK-B': late }, perf })
    out('PROOF 3 sold: new', hero(sold, 'n'), 'cell', calendar(sold, 'n').cells[18], '| mid', hero(sold, 'm'), '| old', hero(sold, 'o'), 'cell', calendar(sold, 'o').cells[18])
    expect(hero(sold, 'n')).toMatch(/^\+\$50\.00/)
  })
  it('held, seen on Saturday', () => {
    const now = clock('2026-12-19', '12:00'), held = books(now, { accounts: [typed], positions: [{ ...p, accountId: 'm', source: 'manual', entryDate: '2026-01-12T00:00:00Z' }], prices: { 'BRK-B': late } })
    out('PROOF 3 held, by hand: new', hero(held, 'n'), '| old', hero(held, 'o'))
    expect(hero(held, 'n')).toMatch(/^\+\$50\.00/)
  })
})

describe('4. a coin sold on January 2', () => {
  it('seen on January 15', () => {
    const now = clock('2027-01-15', '12:00')
    const b = books(now, { accounts: [typed], trades: [{ id: 't', accountId: 'm', symbol: 'BTCUSD', side: 'Long', shares: 1, entryPrice: 900, entryDate: '2026-12-10T00:00:00Z', exitPrice: 1400, exitDate: '2027-01-02T00:00:00Z', pnlDollar: 500, pnlDollarNet: 500 }] })
    const say = (k) => ({ year: overview(b, k).year, month: overview(b, k).month, december: calendar(b, k, { month: '2026-12' }).month, january: calendar(b, k, { month: '2027-01' }).month })
    out('PROOF 4 new', say('n'), 'mid', say('m'), 'old', say('o'))
    expect(say('n')).toMatchObject({ year: '+$500.00', month: '+$500.00' })
  })
})

describe('5. a coin bought in the evening', () => {
  it('1 BTCUSD bought on Thursday at 21:00 at 960 (its day began at 950), seen on Friday 11:00 at 955', () => {
    const now = clock('2026-12-18', '11:00'), prices = { BTCUSD: { price: 955, prev_close: 950, change_pct: 0.53, asset_class: 'crypto', market_session: 'regular' } }
    const b = books(now, { accounts: [typed], positions: [{ id: 'p', accountId: 'm', symbol: 'BTCUSD', side: 'Long', shares: 1, entryPrice: 960, entryDate: '2026-12-17T00:00:00Z', source: 'manual' }], prices })
    out('PROOF 5 new', hero(b, 'n'), 'open', overview(b, 'n').open, '| mid', hero(b, 'm'), '| old', hero(b, 'o'))
    expect(hero(b, 'n')).toMatch(/^−\$5\.00/)
  })
})
