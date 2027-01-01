// Throw-away: the cures for what was sold, on my own copy of the widget's model.
import { afterEach, it, expect, vi } from 'vitest'
import * as fixP from './fixPortfolioModel.js'
import { CODE, NY, dayFor, load, r2 } from './kit.js'

afterEach(() => { vi.useRealTimers() })
const hand = { id: 'b', name: 'B', balanceSource: 'manual', startingBalance: 50000, accountSize: 50000 }
const today = (M, stamp, trade, row) => r2(M({ accounts: [hand], positions: [], trades: [trade], options: [], prices: row ? { [trade.symbol]: row } : {}, marks: null, perf: {}, today: dayFor('new', stamp), sessionClosed: false, lastClosedSessionET: null }).today)

it('sold ones', () => {
  const { sets } = load('live')
  vi.useFakeTimers({ toFake: ['Date'] })
  const out = []
  const coin = { id: 't', accountId: 'b', symbol: 'BTCUSD', side: 'Long', shares: 0.5, entryPrice: 60000, exitPrice: 90000, entryDate: '2026-11-10T17:00:00+00:00', exitDate: '2026-12-18T17:00:00+00:00', pnlDollar: 15000, pnlDollarNet: 15000 }
  const prev = { '2026-12-18': 89000, '2026-12-19': 90500, '2026-12-20': 91000 }
  for (const stamp of ['2026-12-18T12:30', '2026-12-18T19:01', '2026-12-20T12:00']) {
    vi.setSystemTime(NY(...stamp.split('T')))
    const row = { price: 91200, prev_close: prev[new Date().toISOString().slice(0, 10)], change_pct: 1, asset_class: 'crypto', market_session: 'regular' }
    out.push(`coin ${stamp}: now ${today(CODE.new.book, stamp, coin, row)}, with the cure ${today(fixP.buildBook, stamp, coin, row)}`)
  }
  const thin = { id: 't', accountId: 'b', symbol: 'THIN', side: 'Long', shares: 10, entryPrice: 20, exitPrice: 51.5, entryDate: '2026-12-01T17:00:00+00:00', exitDate: '2027-01-04T12:55:00+00:00', pnlDollar: 315, pnlDollarNet: 315 }
  vi.setSystemTime(NY('2027-01-04', '08:00'))
  const r = sets.zero_maps['2027-01-04T08:00'].rows.THIN
  out.push(`THIN at 8:00: now ${today(CODE.new.book, '2027-01-04T08:00', thin, r)}, with the cure ${today(fixP.buildBook, '2027-01-04T08:00', thin, r)}`)
  const live = { id: 't', accountId: 'b', symbol: 'LIVE', side: 'Long', shares: 10, entryPrice: 20, exitPrice: 101, entryDate: '2026-12-01T17:00:00+00:00', exitDate: '2026-12-18T17:00:00+00:00', pnlDollar: 810, pnlDollarNet: 810 }
  vi.setSystemTime(NY('2026-12-19', '12:00'))
  for (const set of ['zero_maps', 'zero_nomaps']) { const row = sets[set]['2026-12-19T12:00'].rows.LIVE; out.push(`LIVE on Saturday, ${set}, row ${row.price}/${row.prev_close}: now ${today(CODE.new.book, '2026-12-19T12:00', live, row)}, with the cure ${today(fixP.buildBook, '2026-12-19T12:00', live, row)}`) }
  console.log(out.join('\n'))
  expect(out.length).toBe(6)
})
