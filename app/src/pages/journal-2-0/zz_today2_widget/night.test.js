// Sales and buys outside the day: in the night of a 24 hour market, in the evening, and coins bought after their day has turned.
import { afterEach, describe, it, vi } from 'vitest'
import { books, ny, out, r2, stockRow, typed } from './world.js'
afterEach(() => vi.useRealTimers())
const C = { '2026-12-16': 57, '2026-12-17': 58, '2026-12-18': 61, '2026-12-21': 62, '2026-12-22': 63 }
const broker = (cash) => ({ id: 'b', name: 'B', balanceSource: 'broker', brokerCash: cash, brokerTotalEquity: cash })
const clock = (day, hm) => { const now = ny(day, hm); vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true }); vi.setSystemTime(now); return now }
const say = (tag, b) => out(tag, 'new', r2(b.n.today), 'mid', r2(b.m.today), 'old', r2(b.o.today), '| session', b.session)
describe('a stock', () => {
  it('a broker account: 10 BBB held since December 1, sold at 2:00 in the night to Monday at 61.50 (Friday closed at 61, Thursday at 58)', () => {
    for (const [hm, px] of [['02:30', null], ['04:30', null], ['08:00', null], ['08:00', 61.5], ['11:00', 62]]) {
      const now = clock('2026-12-21', hm), base = { id: 'x', accountId: 'b', symbol: 'BBB', side: 'Long', shares: 10, entryPrice: 50, entryDate: '2026-12-01T15:00:00Z', source: 'broker' }
      const prices = { BBB: stockRow(now, C, px) }
      const sold = { ...base, exitPrice: 61.5, exitDate: ny('2026-12-21', '02:00').toISOString(), pnlDollar: 115, pnlDollarNet: 115 }
      say(`NIGHT ${hm} ${px == null ? 'no trade yet ' : `traded at ${px}`} held`, books(now, { accounts: [broker(1000)], positions: [base], prices }))
      say(`NIGHT ${hm} ${px == null ? 'no trade yet ' : `traded at ${px}`} sold`, books(now, { accounts: [broker(1615)], trades: [sold], prices }))
    }
  })
  it('a broker account: bought on Monday at 19:30 at 62.50 (Monday closed at 62), seen on Tuesday at 11:00 at 63, open and sold', () => {
    const now = clock('2026-12-22', '11:00'), base = { id: 'x', accountId: 'b', symbol: 'BBB', side: 'Long', shares: 10, entryPrice: 62.5, entryDate: ny('2026-12-21', '19:30').toISOString(), source: 'broker' }
    const prices = { BBB: stockRow(now, C, 63) }
    say('EVENING open', books(now, { accounts: [broker(1000)], positions: [base], prices }))
    say('EVENING sold', books(now, { accounts: [broker(1630)], trades: [{ ...base, exitPrice: 63, exitDate: ny('2026-12-22', '10:59').toISOString(), pnlDollar: 5, pnlDollarNet: 5 }], prices }))
  })
})
describe('a coin', () => {
  it('bought on Thursday at 21:00 at 960 (its day turned at 19:00 at 950), and what "Today" says after that', () => {
    for (const [day, hm, price, prev] of [['2026-12-17', '21:30', 955, 950], ['2026-12-18', '00:30', 955, 950], ['2026-12-18', '11:00', 955, 950], ['2026-12-18', '18:50', 955, 950], ['2026-12-18', '19:10', 957, 955]]) {
      const now = clock(day, hm), prices = { BTCUSD: { price, prev_close: prev, change_pct: (price / prev - 1) * 100, asset_class: 'crypto', market_session: 'regular' } }
      for (const [how, entryDate] of [['typed', '2026-12-17T00:00:00Z'], ['exact', ny('2026-12-17', '21:00').toISOString()]]) {
        const b = books(now, { accounts: [typed], positions: [{ id: 'c', accountId: 'm', symbol: 'BTCUSD', side: 'Long', shares: 1, entryPrice: 960, entryDate, source: 'manual' }], prices })
        say(`COINBUY ${day} ${hm} at ${price}, ${how} date, open P&L ${price - 960}: Today`, b)
      }
    }
  })
})
