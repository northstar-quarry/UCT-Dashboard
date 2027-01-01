// A deposit on an ordinary Wednesday: the percent on the tile and the one in the calendar, in the three versions.
import { afterEach, it, vi } from 'vitest'
import { books, ny, out, stockRow } from './world.js'
import { calendar, overview } from './views.jsx'
afterEach(() => vi.useRealTimers())
it('5,000 put into an account of 10,000 on the day it makes 150', () => {
  const now = ny('2026-12-16', '11:00'); vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true }); vi.setSystemTime(now)
  const row = stockRow(now, { '2026-12-14': 99, '2026-12-15': 100, '2026-12-16': 103 }, 103)
  const pos = { id: 'p', accountId: 'b', symbol: 'AAA', side: 'Long', shares: 50, entryPrice: 90, entryDate: '2026-11-02T15:00:00Z', source: 'broker' }
  const value = 10000 + 5150
  const b = books(now, { accounts: [{ id: 'b', name: 'B', balanceSource: 'broker', brokerCash: 10000, brokerTotalEquity: value }], positions: [pos], prices: { AAA: row },
    perf: { b: { equitySeries: [{ date: '2026-11-30', value: 10000 }, { date: '2026-12-14', value: 9950 }, { date: '2026-12-15', value: 10000 }, { date: '2026-12-16', value }], flows: [{ date: '2026-12-16', amount: 5000 }] } } })
  for (const k of ['n', 'm', 'o']) {
    const o = overview(b, k, { view: { unit: 'pct' } }), c = calendar(b, k, { view: { unit: 'pct' } }), d = overview(b, k)
    out('DEPOSIT', k, 'Today', d.day, 'tile', o.day, 'cell', c.cells[16], '| this month', d.month, 'tile', o.month, 'calendar', c.month)
  }
})
