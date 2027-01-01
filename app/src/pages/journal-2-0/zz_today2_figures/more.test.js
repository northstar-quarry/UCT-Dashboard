// Throw-away: options beside shares in the evening; a coin sold in the evening; the widget's percent under broker marks.
import { afterEach, it, expect, vi } from 'vitest'
import { CODE, NY, closedNow, dayFor, lastClosed, load, r2 } from './kit.js'

afterEach(() => { vi.useRealTimers() })
const account = { id: 'b', name: 'B', balanceSource: 'broker', brokerTotalEquity: 50000, brokerCash: 40000, brokerBalanceSyncedAt: null }
const hand = { id: 'm', name: 'M', balanceSource: 'manual', startingBalance: 50000, accountSize: 50000 }

it('shares and an option: the account line through the close', () => {
  const { sets } = load('live')
  vi.useFakeTimers({ toFake: ['Date'] })
  const positions = [{ id: 'p', symbol: 'LIVE', side: 'Long', shares: 10, entryPrice: 80, entryDate: '2026-11-10T00:00:00+00:00', source: 'broker', accountId: 'b' }]
  const option = { id: 's1', accountId: 'b', underlying: 'CCC', strategyType: 'long_call', status: 'open', source: 'broker', entryDate: '2026-12-01', netEntry: 300, fees: 0, brokerCurrentValue: 800, legs: [{ legIndex: 0, side: 'buy', contractType: 'call', strike: 50, expiration: '2027-02-19', qty: 1, entryPrice: 3 }] }
  const marks = { s1: { currentValue: 800, prevCloseValue: 500, entryEstimated: false } }      // +300 today, as the server's option marks say it
  const out = []
  for (const stamp of ['2026-12-31T15:59', '2026-12-31T16:05', '2026-12-31T18:00', '2026-12-31T20:01']) {
    vi.setSystemTime(NY(...stamp.split('T')))
    const prices = sets.zero_maps[stamp].rows, line = [stamp]
    for (const code of ['new', 'old']) {
      const C = CODE[code], iso = dayFor(code, stamp)
      const live = C.calc.brokerLiveSummary(account, positions, [option], prices, iso, marks, false)
      const h = C.head({ account, live, positions, prices, optionMarketValue: 800, todayIso: iso, preferBrokerMarks: false })
      const b = C.book({ accounts: [account], positions, trades: [], options: [option], prices, marks, perf: {}, today: iso, sessionClosed: closedNow(), lastClosedSessionET: lastClosed() })
      line.push(`${code}: ${h.word} ${r2(h.today)}${h.after ? `, after hours ${r2(h.after.dollar)}` : ''} | widget ${r2(b.today)} = rows ${b.rows.map((r) => r2(r.day))}`)
    }
    out.push(line.join('   '))
  }
  console.log(out.join('\n'))
  expect(out.length).toBe(4)
})

it('a coin sold at 19:30 New York', () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const prev = { '2026-12-15': 88000, '2026-12-16': 88500, '2026-12-17': 88900 }
  // Tuesday Dec 15 at 19:30 in New York is 0:30 of the 16th in London: the coin's day began at 88,500, half an hour before the sale at 88,600
  const trade = { id: 't', accountId: 'm', symbol: 'BTCUSD', side: 'Long', shares: 0.5, entryPrice: 60000, exitPrice: 88600, entryDate: '2026-11-10T17:00:00+00:00', exitDate: '2026-12-16T00:30:00+00:00', pnlDollar: 14300, pnlDollarNet: 14300 }
  const out = []
  for (const stamp of ['2026-12-15T19:45', '2026-12-15T23:30', '2026-12-16T03:59', '2026-12-16T04:01']) {
    vi.setSystemTime(NY(...stamp.split('T')))
    const prices = { BTCUSD: { price: 88700, prev_close: prev[new Date().toISOString().slice(0, 10)], change_pct: 1, asset_class: 'crypto', market_session: 'regular' } }
    const of = (code) => r2(CODE[code].book({ accounts: [hand], positions: [], trades: [trade], options: [], prices, marks: null, perf: {}, today: dayFor(code, stamp), sessionClosed: false, lastClosedSessionET: null }).today)
    out.push([stamp, of('new'), of('mid'), of('old')])
  }
  console.log(out.map(([s, a, b, c]) => `${s}  now ${a} | before the newest commit ${b} | before the change ${c}`).join('\n'))
  expect(out[0].slice(1)).toEqual([14300, 50, 50])
})

it('the percent of one row under broker marks: the list and the widget', () => {
  const { sets } = load('live')
  vi.useFakeTimers({ toFake: ['Date'] })
  const out = []
  for (const [stamp, sym, set, m] of [
    ['2027-01-02T12:00', 'LIVE', 'zero_maps', { brokerPrice: 102.05, brokerPriceSession: '2026-12-31', brokerPricePrev: 94.97, brokerPrevSession: '2026-12-30' }],
    ['2027-01-02T12:00', 'LIVE', 'zero_nomaps', { brokerPrice: 102.05, brokerPriceSession: '2026-12-31', brokerPricePrev: 94.97, brokerPrevSession: '2026-12-30' }],
    ['2026-12-23T03:59', 'DEAD', 'zero_maps', { brokerPrice: 26, brokerPriceSession: '2026-12-22', brokerPricePrev: 25.5, brokerPrevSession: '2026-12-21' }],
  ]) {
    const all = sets[set][stamp] || sets[set]['2026-12-22T23:30']
    vi.setSystemTime(NY(...stamp.split('T')))
    const row = all.rows[sym], p = { id: 'p', symbol: sym, side: 'Long', shares: 10, entryPrice: 20, entryDate: '2026-11-10T00:00:00+00:00', source: 'broker', accountId: 'b', ...m }
    const C = CODE.new, iso = dayFor('new', stamp), prices = { [sym]: row }
    const l = C.rows([p], prices, iso, true)[0], w = C.share(p, { prices, today: iso, prefer: true })
    out.push(`${stamp} ${sym} ${set} feed ${row.price}/${row.prev_close}: list ${r2(l.changePct)}% (${r2(l.todayDollar)}) | widget % Chg ${r2(w.chg)}% beside Today $ ${r2(w.day)} | position page head ${r2(C.calc.dayPctFor(row, iso))}%`)
  }
  console.log(out.join('\n'))
  expect(out.length).toBe(3)
})
