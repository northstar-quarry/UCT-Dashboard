// Throw-away: a holding bought in two goes, on its own page and in the Portfolio widget; and coins that are held.
import { afterEach, it, expect, vi } from 'vitest'
import { combinePositions } from '../components/position/PositionDetailPage'
import { CODE, NY, dayFor, load, r2 } from './kit.js'

afterEach(() => { vi.useRealTimers() })
const hand = { id: 'm', name: 'M', balanceSource: 'manual', startingBalance: 50000, accountSize: 50000 }

it('two lots, one of them bought in the session shown', () => {
  const { sets } = load('live')
  vi.useFakeTimers({ toFake: ['Date'] })
  // closes: Dec 30 95, Dec 31 102. Ten since November at 80, ten more on Dec 31 at 100.
  const lot = (id, entryPrice, entryDate) => ({ id, symbol: 'LIVE', side: 'Long', shares: 10, entryPrice, entryDate, source: 'manual', accountId: 'm' })
  const lots = [lot('a', 80, '2026-11-10T00:00:00+00:00'), lot('b', 100, '2026-12-31T00:00:00+00:00')]
  const out = []
  for (const stamp of ['2026-12-31T12:00', '2026-12-31T18:00', '2027-01-02T12:00', '2027-01-04T08:00']) {
    vi.setSystemTime(NY(...stamp.split('T')))
    const prices = sets.zero_maps[stamp].rows, line = [stamp]
    for (const code of ['new', 'old']) {
      const C = CODE[code], iso = dayFor(code, stamp)
      const page = combinePositions(lots).map((p) => C.page(p, prices.LIVE, 50000, iso, false).todayDollar)
      const list = C.rows(lots, prices, iso, false).map((r) => r.todayDollar)
      const book = C.book({ accounts: [hand], positions: lots, trades: [], options: [], prices, marks: null, perf: {}, today: iso, sessionClosed: false, lastClosedSessionET: null })
      line.push(`${code}: position page ${page.map(r2)} | rows ${list.map(r2)} | widget ${r2(book.today)}`)
    }
    out.push(line.join('  '))
  }
  console.log(out.join('\n'))
  expect(out.length).toBe(4)
})

it('coins that are held: the same as before the change, at every moment', () => {
  const diffs = new Map()
  let n = 0
  for (const server of ['live', 'holiday']) {
    const { sets } = load(server)
    for (const [stamp, { rows }] of Object.entries(sets.zero_maps)) {
      vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NY(...stamp.split('T')))
      for (const entryDate of ['2026-11-10T17:00:00+00:00', '2026-12-18T17:00:00+00:00', '2026-12-19T01:00:00+00:00', '2026-12-19T00:00:00+00:00', '2026-12-20T17:00:00+00:00', '2026-12-31T17:00:00+00:00', '2027-01-01T17:00:00+00:00', '2027-01-02T00:00:00+00:00', '2027-01-04T01:00:00+00:00', '2027-01-04T17:00:00+00:00']) {
        if (Date.parse(entryDate) > Date.now()) continue
        for (const side of ['Long', 'Short']) {
          const p = { id: 'c', symbol: 'BTCUSD', side, shares: 0.123, entryPrice: 1200, entryDate, source: 'manual', accountId: 'm' }
          const got = ['new', 'old'].map((code) => {
            const C = CODE[code], iso = dayFor(code, stamp), prices = { BTCUSD: rows.BTCUSD }
            const r = C.rows([p], prices, iso, false)[0], w = C.share(p, { prices, today: iso }), g = C.page(p, rows.BTCUSD, 1e5, iso, false), s = C.calc.brokerLiveSummary(hand, [p], [], prices, iso, null, false)
            return JSON.stringify([r.todayDollar, r.changePct, w.day, w.chg, g.todayDollar, s.today].map(r2))
          })
          n++
          if (got[0] !== got[1]) { const k = entryDate; const x = diffs.get(k) || { n: 0, eg: `${stamp} ${side} new ${got[0]} old ${got[1]}` }; x.n++; diffs.set(k, x) }
        }
      }
    }
  }
  console.log('coins checked', n, 'different', JSON.stringify([...diffs], null, 1).slice(0, 2500))
  expect(n).toBeGreaterThan(100)
})
