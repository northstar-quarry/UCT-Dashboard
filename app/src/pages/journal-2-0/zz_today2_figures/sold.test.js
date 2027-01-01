// Throw-away: a broker account with one stock held and one sold in the session: the Journal's account line beside the Portfolio widget.
import { afterEach, it, expect, vi } from 'vitest'
import { CODE, NY, closedNow, dayFor, lastClosed, load, r2 } from './kit.js'

afterEach(() => { vi.useRealTimers() })
const account = { id: 'b', name: 'B', balanceSource: 'broker', brokerTotalEquity: 50000, brokerCash: 40000, brokerBalanceSyncedAt: null }

it('one held, one sold on December 31', () => {
  const { sets } = load('live')
  vi.useFakeTimers({ toFake: ['Date'] })
  // LIVE: closes 95, 102. THIN: 47.5, 51; ten of it sold at noon for 50
  const positions = [{ id: 'p', symbol: 'LIVE', side: 'Long', shares: 10, entryPrice: 80, entryDate: '2026-11-10T15:00:00+00:00', source: 'broker', accountId: 'b' }]
  const trades = [{ id: 't', accountId: 'b', symbol: 'THIN', side: 'Long', shares: 10, entryPrice: 30, exitPrice: 50, entryDate: '2026-11-10T15:00:00+00:00', exitDate: '2026-12-31T17:00:00+00:00', pnlDollar: 200, pnlDollarNet: 200 }]
  const out = []
  for (const stamp of ['2026-12-31T15:59', '2026-12-31T18:00', '2026-12-31T23:30', '2027-01-01T00:30', '2027-01-02T12:00', '2027-01-04T03:59', '2027-01-04T04:10']) {
    vi.setSystemTime(NY(...stamp.split('T')))
    const prices = sets.zero_maps[stamp].rows, line = [stamp]
    for (const code of ['new', 'old']) {
      const C = CODE[code], iso = dayFor(code, stamp)
      const live = C.calc.brokerLiveSummary(account, positions, [], prices, iso, null, false)
      const h = C.head({ account, live, positions, prices, optionMarketValue: 0, todayIso: iso, preferBrokerMarks: false })
      const b = C.book({ accounts: [account], positions, trades, options: [], prices, marks: null, perf: {}, today: iso, sessionClosed: closedNow(), lastClosedSessionET: lastClosed() })
      line.push(`${code}: account line ${h.word} ${r2(h.today)} | widget ${r2(b.today)}`)
    }
    out.push(line.join('   '))
  }
  console.log(out.join('\n'))
  expect(out.length).toBe(7)
})
