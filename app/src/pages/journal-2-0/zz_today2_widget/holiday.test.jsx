// January 1, 2027: the rows as the live server gives them on a holiday (read like a trading day) and as the corrected server will.
import { afterEach, it, vi } from 'vitest'
import { books, ny, out, r2, typed } from './world.js'
import { calendar, overview } from './views.jsx'
afterEach(() => vi.useRealTimers())
// SPY: Dec 30 closed at 729.61, Dec 31 at 723.41, its evening's last trade was 722.47
const shut = { price: 723.41, prev_close: 729.61, change_pct: -0.85, day_close: 723.41, ext_price: 722.47, ext_session: 'post_market' }
const LIVE = { '07:00': { ...shut, day_close: null, ext_session: 'pre_market' }, '12:00': { price: 722.47, prev_close: 729.61, change_pct: -0.98, day_close: 723.41, ext_price: null, ext_session: null }, '18:00': shut }
const held = (id, src, o) => ({ id: `p${id}${o?.id || ''}`, accountId: id, symbol: 'SPY', side: 'Long', shares: 10, entryPrice: 700, entryDate: '2026-11-02T15:00:00Z', source: src, ...o })
it.each(['07:00', '12:00', '18:00', '21:00'])('at %s', (hm) => {
  const now = ny('2027-01-01', hm); vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true }); vi.setSystemTime(now)
  for (const [server, row] of [['live server', LIVE[hm] || shut], ['corrected server', shut]]) {
    const marks = server === 'live server' && hm > '09:30' ? { brokerPrice: 723.4, brokerPriceSession: '2027-01-01', brokerPricePrev: 723.4, brokerPrevSession: '2026-12-31' } : { brokerPrice: 723.4, brokerPriceSession: '2026-12-31', brokerPricePrev: 729.6, brokerPrevSession: '2026-12-30' }
    const acc = { id: 'b', name: 'B', balanceSource: 'broker', brokerCash: 5000, brokerTotalEquity: 12234, brokerBalanceSyncedAt: ny('2027-01-01', hm > '09:30' ? '11:00' : '03:40').toISOString() }
    const sold = { id: 't', accountId: 'm', symbol: 'SPY', side: 'Long', shares: 10, entryPrice: 700, exitPrice: 725, entryDate: '2026-11-02T00:00:00Z', exitDate: '2026-12-31T00:00:00Z', pnlDollar: 250, pnlDollarNet: 250 }
    const b = books(now, { accounts: [typed, acc], prices: { SPY: row }, trades: [sold],
      positions: [held('m', 'manual', { stopPrice: 680 }), held('m', 'manual', { id: 'new', entryPrice: 724, entryDate: '2026-12-31T00:00:00Z' }), held('b', 'broker', marks)],
      perf: { b: { equitySeries: [{ date: '2026-12-30', value: 12296 }, { date: '2026-12-31', value: 12234 }, { date: '2027-01-01', value: 12234 }], flows: [] } } })
    const o = overview(b, 'n'), c = calendar(b, 'n', { day: '2026-12-31' })
    out('HOLIDAY', hm, server, 'session', b.session, '| rows', b.n.rows.map((r) => r2(r.day)), '| Today', o.day, 'cell', c.cells[31], 'week', o.week, 'month', o.month, c.month, '|', o.closed, '| before the change', overview(b, 'o').day)
  }
})
