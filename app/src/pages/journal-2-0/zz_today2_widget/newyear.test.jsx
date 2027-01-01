import { afterEach, describe, it, vi } from 'vitest'
import { books, N, O, ny, out, r2, typed } from './world.js'
import { overview, calendar } from './views.jsx'
afterEach(() => vi.useRealTimers())
const coin = (id, day, pnl) => ({ id, accountId: 'm', symbol: 'BTCUSD', side: 'Long', shares: 1, entryPrice: 900, entryDate: '2026-12-10T00:00:00Z', exitPrice: 900 + pnl, exitDate: `${day}T00:00:00Z`, pnlDollar: pnl, pnlDollarNet: pnl })
describe('a coin sold on the first weekend of 2027', () => {
  for (const sale of ['2027-01-01', '2027-01-02', '2027-01-03']) {
    it.each([['2027-01-04', '03:30'], ['2027-01-04', '10:00'], ['2027-01-15', '12:00'], ['2027-06-30', '12:00']])(`sold ${sale}, seen %s %s`, (day, hm) => {
      const now = ny(day, hm); vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true }); vi.setSystemTime(now)
      const b = books(now, { accounts: [typed], trades: [coin('c', sale, 500)], prices: { BTCUSD: { price: 1500, prev_close: 1490, asset_class: 'crypto' } } })
      const a = overview(b, 'n'), z = overview(b, 'o')
      const jan = (k) => { const c = calendar(b, k, { month: '2027-01' }); return [c.head, c.cells, c.month] }, dec = (k) => { const c = calendar(b, k, { month: '2026-12' }); return [c.head, c.cells, c.month] }
      out('NEWYEAR sold', sale, 'seen', day, hm, 'session', b.session, '| new: month', a.month, 'year', a.year, 'Jan', jan('n'), 'Dec', dec('n'), '| old: month', z.month, 'year', z.year, 'Jan', jan('o'), 'Dec', dec('o'))
    })
  }
})
describe('a coin sold on a Monday holiday', () => {
  it.each([['2027-01-18', '12:00'], ['2027-01-19', '10:00'], ['2027-01-20', '10:00']])('sold 2027-01-18, seen %s %s', (day, hm) => {
    const now = ny(day, hm); vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true }); vi.setSystemTime(now)
    const b = books(now, { accounts: [typed], trades: [coin('c', '2027-01-18', 500)], prices: { BTCUSD: { price: 1500, prev_close: 1390, asset_class: 'crypto' } } })
    out('MONDAY', day, hm, 'session', b.session, 'new', overview(b, 'n').day, overview(b, 'n').week, [...b.n.days], 'old', overview(b, 'o').day, overview(b, 'o').week, [...b.o.days])
  })
})
void N; void O; void r2
