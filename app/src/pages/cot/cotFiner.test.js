import { test, expect } from 'vitest'
import { finerPaneDefs, mergeFiner, finerTooltipRows } from './cotFiner'
import { fmtMonthDay } from './cotFormat'

const ANSWER = {
  state: 'ok', report: 'tff', report_name: 'Traders in Financial Futures',
  classes: [{ key: 'dealer', cftc: 'Dealer/Intermediary' }, { key: 'leveraged_funds', cftc: 'Leveraged Funds' }],
  rows: [
    { date: '2026-11-17', classes: { dealer: { long: 10, short: 4 }, leveraged_funds: { long: 1, short: 9 } } },
    { date: '2026-11-24', classes: { dealer: null, leveraged_funds: { long: 5, short: null } } },
  ],
}

test('pane defs follow the report classes with readable labels', () => {
  const defs = finerPaneDefs(ANSWER)
  expect(defs.map(d => d.label)).toEqual(['Dealers', 'Leveraged funds'])
  expect(defs[0].field).toBe('fin_dealer')
  expect(finerPaneDefs({ state: 'not_built' })).toBeNull()
})

test('mergeFiner adds net per class by date, null where missing', () => {
  const rows = [{ date: '2026-11-10' }, { date: '2026-11-17' }, { date: '2026-11-24' }]
  const out = mergeFiner(rows, ANSWER)
  expect(out[0]).toMatchObject({ fin_dealer: null, fin_leveraged_funds: null })
  expect(out[1]).toMatchObject({ fin_dealer: 6, fin_leveraged_funds: -8 })
  expect(out[2]).toMatchObject({ fin_dealer: null, fin_leveraged_funds: null })
  expect(rows[1].fin_dealer).toBeUndefined()
})

test('tooltip puts the hovered class first', () => {
  const defs = finerPaneDefs(ANSWER)
  const rows = finerTooltipRows({ fin_dealer: 6, fin_leveraged_funds: -8, open_interest: 100 }, 'fin_leveraged_funds', defs)
  expect(rows[0]).toMatchObject({ key: 'fin_leveraged_funds', hot: true, value: '(8)' })
  expect(rows.map(r => r.key)).toContain('openInterest')
})

test('fmtMonthDay never shows a raw timestamp', () => {
  expect(fmtMonthDay('2026-11-27T20:50:02.310892+00:00')).toBe('Nov 27')
  expect(fmtMonthDay('2026-09-19 15:50:00')).toBe('Sep 19')
  expect(fmtMonthDay('2026-01-02')).toBe('Jan 2')
  expect(fmtMonthDay(null)).toBe('')
})
