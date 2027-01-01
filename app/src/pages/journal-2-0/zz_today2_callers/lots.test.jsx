// One stock bought in two goes, the second one on Friday at 100: the list, the account and the position page, now and before the change.
import { expect, it } from 'vitest'
import { combinePositions } from '../components/position/PositionDetailPage'
import { yourPositionModel } from '../lib/positionDetail'
import { buildEquityRows } from '../lib/holdingsRows'
import { brokerLiveSummary } from '../../../lib/journal-2-0'
import { yourPositionModel as oldModel } from './oldPositionDetail.js'
import { buildEquityRows as oldRows } from './oldHoldingsRows.js'
import { brokerLiveSummary as oldSummary } from './oldCalc.js'
import { shownSessionET } from '../../../utils/marketSession'
import { at, stock, wall } from './world'

const AAA = stock({
  '2026-12-16': { pre: null, open: 90, close: 90, post: null },
  '2026-12-17': { pre: null, open: 92, close: 95, post: 95 },
  '2026-12-18': { pre: { from: 240, price: 96 }, open: 100, close: 102, post: 102 },
  '2026-12-21': { pre: { from: 420, price: 103 }, open: 104, close: 105, post: 105 },
})
const lot = (o) => ({ symbol: 'AAA', side: 'Long', shares: 10, source: 'manual', entryDate: '2026-12-01', entryPrice: 80, ...o })
const lots = [lot({ id: 1 }), lot({ id: 2, entryDate: '2026-12-18', entryPrice: 100 })]
const sum = (a) => a.reduce((x, y) => x + y, 0)
const TIMES = [['Fri 15:55', at('2026-12-18', 15, 55)], ['Fri 21:00', at('2026-12-18', 21)], ['Sat 12:00', at('2026-12-19', 12)], ['Mon 03:59', at('2026-12-21', 3, 59)], ['Mon 05:00', at('2026-12-21', 5)]]

it('two lots, now and before', () => {
  for (const [label, now] of TIMES) {
    const row = AAA.rowAt(now), session = shownSessionET(now), day = wall(now).day
    const f = (rows, model, summary, d) => `list ${sum(rows(lots, { AAA: row }, d).map((r) => r.todayDollar)).toFixed(2)}, account ${summary({ balanceSource: 'manual', brokerCash: 0 }, lots, [], { AAA: row }, d).today.toFixed(2)}, position page ${combinePositions(lots).map((p) => model(p, row, 10_000, d).todayDollar.toFixed(2)).join('/')}`
    console.log(`${label}  NOW ${f(buildEquityRows, yourPositionModel, brokerLiveSummary, session)}   WAS ${f(oldRows, oldModel, oldSummary, day)}`)
  }
})

it.each(TIMES)('%s: the position page says what its rows in the list add up to', (label, now) => {
  const row = AAA.rowAt(now), session = shownSessionET(now)
  const list = sum(buildEquityRows(lots, { AAA: row }, session).map((r) => r.todayDollar))
  const page = sum(combinePositions(lots).map((p) => yourPositionModel(p, row, 10_000, session).todayDollar))
  expect(page).toBeCloseTo(list, 2)
})
