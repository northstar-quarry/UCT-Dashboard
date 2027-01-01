import { afterEach, describe, expect, it, vi } from 'vitest'
import { books, ny, out, r2, stockRow, typed } from './world.js'
afterEach(() => vi.useRealTimers())
const C = { '2026-12-15': 55, '2026-12-16': 56, '2026-12-17': 58, '2026-12-18': 61, '2026-12-21': 61 }
const open = { id: 'p', accountId: 'm', symbol: 'BBB', side: 'Long', shares: 10, entryPrice: 50, entryDate: '2026-12-01T00:00:00Z', source: 'manual' }
const sold = (day, ex) => ({ id: 't', accountId: 'm', symbol: 'BBB', side: 'Long', shares: 10, entryPrice: 50, exitPrice: ex, entryDate: '2026-12-01T00:00:00Z', exitDate: `${day}T00:00:00Z`, pnlDollar: (ex - 50) * 10, pnlDollarNet: (ex - 50) * 10 })
describe('a stock closed in the Journal at its last price', () => {
  it.each([
    ['Mon 2026-12-21', '05:00', null], ['Mon 2026-12-21', '08:30', null], ['Mon 2026-12-21', '09:45', null],
    ['Mon 2026-12-21', '05:00', 61.5], ['Mon 2026-12-21', '11:00', 62],
  ])('%s %s, traded at %s', (d, hm, px) => {
    const day = d.slice(4), now = ny(day, hm)
    vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true }); vi.setSystemTime(now)
    const row = stockRow(now, C, px)
    const held = books(now, { accounts: [typed], positions: [open], prices: { BBB: row } })
    const gone = books(now, { accounts: [typed], trades: [sold(day, row.price)], prices: { BBB: row } })
    out('CLOSE', d, hm, 'row', { price: row.price, prev: row.prev_close, closed: !!row.market_closed }, 'session', held.session,
      '| Today before the sale: new', r2(held.n.today), 'mid', r2(held.m.today), 'old', r2(held.o.today), '| after it: new', r2(gone.n.today), 'mid', r2(gone.m.today), 'old', r2(gone.o.today))
    expect([r2(held.n.today), r2(gone.n.today)]).toEqual([r2((row.price - 61) * 10), r2((row.price - 61) * 10)])
  })
})
