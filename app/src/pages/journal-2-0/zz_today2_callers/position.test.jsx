// The position page beside the list and the account: two lots of one stock, the page's own figures of the day, an option in the morning.
import { expect, it } from 'vitest'
import { combinePositions } from '../components/position/PositionDetailPage'
import { statsModel, yourPositionModel } from '../lib/positionDetail'
import { buildEquityRows } from '../lib/holdingsRows'
import { brokerLiveSummary, dayPctFor } from '../../../lib/journal-2-0'
import { at, stock } from './world'

const AAA = stock({
  '2026-12-16': { pre: null, open: 90, close: 90, post: null },
  '2026-12-17': { pre: null, open: 92, close: 95, post: 95 },
  '2026-12-18': { pre: { from: 240, price: 96 }, open: 100, close: 102, post: 102 },
  '2026-12-21': { pre: { from: 420, price: 103 }, open: 104, close: 105, post: 105 },
})

it('two lots: one held for weeks, one bought on Friday at 100', () => {
  const lot = (o) => ({ symbol: 'AAA', side: 'Long', shares: 10, source: 'manual', entryDate: '2026-12-01', entryPrice: 80, ...o })
  const lots = [lot({ id: 1 }), lot({ id: 2, entryDate: '2026-12-18', entryPrice: 100 })]
  for (const [label, now, session] of [['Friday 15:55', at('2026-12-18', 15, 55), '2026-12-18'], ['Saturday 12:00', at('2026-12-19', 12), '2026-12-18'], ['Monday 5:00', at('2026-12-21', 5), '2026-12-21']]) {
    const row = AAA.rowAt(now)
    const list = buildEquityRows(lots, { AAA: row }, session).map((r) => r.todayDollar)
    const account = brokerLiveSummary({ balanceSource: 'manual', brokerCash: 0 }, lots, [], { AAA: row }, session).today
    const page = combinePositions(lots).map((p) => yourPositionModel(p, row, 10_000, session).todayDollar)
    console.log(`${label}: list rows ${list.map((v) => v.toFixed(2)).join(' + ')} = ${list.reduce((a, b) => a + b, 0).toFixed(2)}; account ${account.toFixed(2)}; position page ${page.map((v) => v.toFixed(2)).join(' / ')}`)
  }
})

it('Monday 5:00: what the position page says of the day', () => {
  const row = AAA.rowAt(at('2026-12-21', 5))
  const daily = [{ t: 20261217, o: 92, h: 96, l: 91, c: 95, v: 1000 }, { t: 20261218, o: 100, h: 103, l: 99, c: 102, v: 2000 }]
  const stats = statsModel({}, daily).filter((s) => /today|^Open$|^Volume$/.test(s.label)).map((s) => `${s.label} ${s.value}`).join(', ')
  console.log(`head ${dayPctFor(row, '2026-12-21').toFixed(2)}% today; stats: ${stats}`)
})

it('Monday 5:00: a stock without a trade and an option whose vendor day is still Friday’s', () => {
  const row = AAA.rowAt(at('2026-12-21', 5))
  const book = [{ symbol: 'AAA', side: 'Long', shares: 10, source: 'broker', entryDate: '2026-12-01', entryPrice: 80 }]
  const option = [{ id: 's', source: 'broker', netEntry: 200, entryDate: '2026-12-01T15:00:00Z', brokerCurrentValue: 400 }]
  const account = { balanceSource: 'broker', brokerCash: 1000 }
  const day = (marks) => brokerLiveSummary(account, book, option, { AAA: row }, '2026-12-21', marks).today
  console.log(`through the vendor's snapshot: ${day({ s: { currentValue: 400, prevCloseValue: 300 } })}; through the daily bars: ${day({ s: { currentValue: 400, prevCloseValue: 400 } })}`)
  expect(true).toBe(true)
})
