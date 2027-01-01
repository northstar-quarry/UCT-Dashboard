// BRK-B over a weekend: its row has no close before (prev_close 0.0, change 0, no moment of the close). Held, and sold on Friday.
import { afterEach, describe, it, vi } from 'vitest'
import { books, N, ny, out, r2, typed } from './world.js'
afterEach(() => vi.useRealTimers())
// Thursday 490, Friday 495. Bought in January at 450.
const day = { price: 495, prev_close: 490, change_pct: 1.02, day_close: 495, ext_session: null }
const late = { price: 495, prev_close: 0, change_pct: 0, day_close: 495, ext_session: null, market_closed: true, session_close_at: null }
const pos = (id) => ({ id: 'p', accountId: id, symbol: 'BRK-B', side: 'Long', shares: 10, entryPrice: 450, entryDate: '2026-01-12T15:00:00Z', source: id === 'b' ? 'broker' : 'manual' })
const sold = (id) => ({ ...pos(id), id: 't', exitPrice: 495, exitDate: id === 'b' ? ny('2026-12-18', '11:00').toISOString() : '2026-12-18T00:00:00Z', pnlDollar: 450, pnlDollarNet: 450 })
describe('a stock with two share classes', () => {
  for (const id of ['m', 'b']) it.each([['2026-12-18', '17:00', day], ['2026-12-18', '21:30', late], ['2026-12-19', '12:00', late], ['2026-12-21', '03:30', late], ['2026-12-21', '05:00', late]])(`account ${id}, %s %s`, (d, hm, row) => {
    const now = ny(d, hm); vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true }); vi.setSystemTime(now)
    const acc = (cash, v) => (id === 'm' ? typed : { id: 'b', name: 'B', balanceSource: 'broker', brokerCash: cash, brokerTotalEquity: v })
    const perf = { b: { equitySeries: [{ date: '2026-12-16', value: 9900 }, { date: '2026-12-17', value: 9900 }, { date: '2026-12-18', value: 9950 }, ...(d > '2026-12-18' ? [{ date: d, value: 9950 }] : [])], flows: [] } }
    const held = books(now, { accounts: [acc(5000, 9950)], positions: [pos(id)], prices: { 'BRK-B': row }, perf })
    const gone = books(now, { accounts: [acc(9950, 9950)], trades: [sold(id)], prices: { 'BRK-B': row }, perf })
    const say = (b, k, M, s) => `${r2(b[k].today)} (Friday ${r2(b[k].days.get('2026-12-18'))}, week ${r2(M.periodOf(b[k], 'week', s).v)})`
    out('DUAL', id === 'm' ? 'by hand' : 'broker', d, hm, '| held: new', r2(held.n.today), 'old', r2(held.o.today), '| sold on Friday: new', say(gone, 'n', N, gone.session), 'mid', r2(gone.m.today), 'old', say(gone, 'o', N, gone.today))
  })
})
