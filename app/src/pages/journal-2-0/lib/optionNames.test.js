// What an option trade is called. The server names them too (a board's cards, the widgets in a note, the exported file), so both read
// one list of examples: tests/test_option_names.py is the other reader.
import { describe, expect, it } from 'vitest'
import { dayInOnePiece, optionClosedToRow, prettyStrategyType, strategyFace } from './optionCalcs'
import names from './__fixtures__/optionNames.json'

it.each([
  ['logged with its days alone: opened at midnight, closed at noon', '2026-12-18T00:00:00+00:00', '2026-12-28T17:00:00+00:00', 10],
  ['opened and closed on one day', '2026-12-18T00:00:00+00:00', '2026-12-18T17:00:00+00:00', 0],
  ['a broker\'s own times', '2026-12-18T15:10:00+00:00', '2026-12-21T19:50:00+00:00', 3],
  ['no day of closing', '2026-12-18T00:00:00+00:00', null, null],
])('held as long as a share trade would be: %s', (_, entryDate, closedAt, days) => {
  expect(optionClosedToRow({ ...names.trades[0].trade, entryDate, closedAt }).holdDays).toBe(days)
})

const EPS = 9
describe('an option trade has one name', () => {
  it.each(names.trades.map((x) => [x.face.symbol, x]))('%s', (_, { trade, face }) => {
    const got = strategyFace(trade)
    expect({ symbol: got.symbol, side: got.side, contracts: got.contracts }).toEqual({ symbol: face.symbol, side: face.side, contracts: face.contracts })
    for (const price of ['entryPrice', 'exitPrice']) {
      if (face[price] == null) expect(got[price]).toBeNull()
      else expect(got[price]).toBeCloseTo(face[price], EPS)
    }
  })

  it('its day stays in one piece where the name needs a second line', () => {
    const broken = names.trades.map((x) => x.face.symbol).filter((name) => !/[A-Z][a-z]{2}\u00a0\d{1,2}/.test(dayInOnePiece(name)))
    expect(broken).toEqual([])
    expect([dayInOnePiece('F 12/14 call debit spread Jan 5'), dayInOnePiece('NVDA'), dayInOnePiece(undefined)]).toEqual(['F 12/14 call debit spread Jan\u00a05', 'NVDA', undefined])
  })

  it('every kind of strategy by itself, in sentence case', () => {
    expect(Object.fromEntries(Object.keys(names.types).map((t) => [t, prettyStrategyType(t)]))).toEqual(names.types)
    for (const word of Object.values(names.types)) expect(word).toMatch(/^[A-Z][a-z]*( [a-z]+)*$/)
  })
})
