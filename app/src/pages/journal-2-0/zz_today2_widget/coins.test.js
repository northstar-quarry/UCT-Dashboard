import { afterEach, describe, expect, it, vi } from 'vitest'
import { books, N, ny, out, r2, typed } from './world.js'
import { todayET } from '../lib/tradingDay'
afterEach(() => vi.useRealTimers())
// the coin's price at each 0:00 UTC that begins the named UTC day, and its row at a moment
const ZERO = { '2026-12-17': 940, '2026-12-18': 950, '2026-12-19': 1010, '2026-12-20': 1040, '2026-12-21': 1060, '2026-12-22': 1080 }
const coinRow = (now, px) => ({ price: px, prev_close: ZERO[now.toISOString().slice(0, 10)], change_pct: 0, day_close: px, asset_class: 'crypto', market_session: 'regular', ext_price: null, ext_session: null })
const open = (o) => ({ id: 'p', accountId: 'm', symbol: 'BTCUSD', side: 'Long', shares: 1, entryPrice: 300, entryDate: '2026-03-10T00:00:00Z', source: 'manual', ...o })
const sold = (ex, exitDate, o) => ({ id: 't', accountId: 'm', symbol: 'BTCUSD', side: 'Long', shares: 1, entryPrice: 300, entryDate: '2026-03-10T00:00:00Z', exitPrice: ex, exitDate, pnlDollar: ex - (o?.entryPrice ?? 300), pnlDollarNet: ex - (o?.entryPrice ?? 300), ...o })
const at = (day, hm, px) => { const now = ny(day, hm); vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true }); vi.setSystemTime(now); return { now, row: coinRow(now, px) } }

describe('a coin closed in the Journal at its price now: Today stays what it was a second before', () => {
  it.each([
    ['2026-12-17', '12:00', 945], ['2026-12-17', '18:50', 948], ['2026-12-17', '19:10', 949], ['2026-12-17', '21:00', 960], ['2026-12-17', '23:50', 965],
    ['2026-12-18', '00:30', 966], ['2026-12-18', '12:00', 1000], ['2026-12-18', '20:00', 1005], ['2026-12-19', '12:00', 1030], ['2026-12-19', '20:00', 1035], ['2026-12-20', '12:00', 1050], ['2026-12-20', '20:00', 1065],
  ])('%s %s at %s', (day, hm, px) => {
    const { now, row } = at(day, hm, px)
    const held = books(now, { accounts: [typed], positions: [open()], prices: { BTCUSD: row } })
    const byHand = books(now, { accounts: [typed], trades: [sold(px, `${todayET(now)}T00:00:00Z`)], prices: { BTCUSD: row } })
    const byFile = books(now, { accounts: [typed], trades: [sold(px, now.toISOString())], prices: { BTCUSD: row } })
    out('COIN', day, hm, 'session', held.session, 'prev', row.prev_close, 'px', px, '| held: new', r2(held.n.today), 'mid', r2(held.m.today), 'old', r2(held.o.today), '| sold: new', r2(byHand.n.today), 'with its time', r2(byFile.n.today), 'mid', r2(byHand.m.today), 'old', r2(byHand.o.today))
    expect.soft([r2(held.n.today), r2(byHand.n.today), r2(byFile.n.today)]).toEqual([px - row.prev_close, px - row.prev_close, px - row.prev_close])
  })
})

describe('bought on Friday, sold on Saturday', () => {
  it.each([['2026-12-19', '12:00'], ['2026-12-19', '18:50'], ['2026-12-19', '19:10'], ['2026-12-20', '12:00'], ['2026-12-21', '05:00']])('seen %s %s', (day, hm) => {
    const { now, row } = at(day, hm, 1030)
    const t = sold(1030, '2026-12-19T00:00:00Z', { entryPrice: 960, entryDate: '2026-12-18T00:00:00Z' })
    const b = books(now, { accounts: [typed], trades: [t], prices: { BTCUSD: row } })
    const say = (k, M, s) => [r2(k.days.get('2026-12-18')), r2(M.periodOf(k, 'week', s).v), r2(k.value), k.curve.map((p) => r2(p.value))]
    out('FRI-SAT', day, hm, 'session', b.session, 'new [cell 18, this week, value, line]', say(b.n, N, b.session), 'mid', say(b.m, N, b.session), 'old', say(b.o, N, b.today))
  })
})
