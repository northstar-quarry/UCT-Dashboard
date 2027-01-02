// The line of a broker account's day: what the shares did, held at both ends to the figures written above it.
import { describe, it, expect } from 'vitest'
import { standAt } from '../../../testing/clock'
import { bookOf, buildIntradayEquitySeries, dayNotes, holdingsOfTheDay, lineOfTheDay, madeAfter } from './intradayEquity.js'

const bars = (...pairs) => pairs.map(([t, c]) => ({ t, c }))

describe('buildIntradayEquitySeries', () => {
  it('adds up what the shares were worth at every bar, and before the first one what they were worth when the day began', () => {
    expect(buildIntradayEquitySeries([
      { shares: 10, start: 100, bars: bars([100, 101], [200, 102]) },
      { shares: -2, start: 200, bars: bars([100, 199], [200, 198]) },
    ])).toEqual([{ t: 99, value: 600, baseline: true }, { t: 100, value: 612 }, { t: 200, value: 624 }])
  })

  it('a holding stands at its start until its first bar, and then at its last close', () => {
    const s = buildIntradayEquitySeries([
      { shares: 10, start: 100, bars: bars([100, 110], [300, 120]) },
      { shares: -2, start: 200, bars: bars([200, 190]) },
    ])
    expect(s.map((p) => p.value)).toEqual([600, 700, 720, 820])
  })

  it('one whose start nobody knows stands at its first close, never at nothing; then the beginning of the day is not known', () => {
    expect(buildIntradayEquitySeries([{ shares: 10, start: 100, bars: bars([100, 105]) }, { shares: 5, bars: bars([200, 50]) }]))
      .toEqual([{ t: 100, value: 1300 }, { t: 200, value: 1300 }])
  })

  it('is null without a bar', () => {
    expect(buildIntradayEquitySeries([])).toBeNull()
    expect(buildIntradayEquitySeries([{ shares: 10, start: 100, bars: [] }, { shares: 5, start: undefined, bars: [] }])).toBeNull()
  })
})

describe('what "Today" has in it from after the close', () => {
  const day = '2026-12-18', bell = Date.parse(`${day}T16:00:00-05:00`) / 1000, later = bell + 5400
  const made = (o) => madeAfter(bell, { positions: [], prices: { AAA: { price: 102, day_close: 102, prev_close: 95 } }, session: day, ...o })
  const sale = (o) => ({ symbol: 'AAA', side: 'Long', shares: 10, from: null, fromAt: null, fromDay: null, to: 120, at: later, day, ...o })
  it('sold then: from that close, or from its own fill when it was bought then too', () => {
    expect([sale(), sale({ side: 'Short' }), sale({ from: 110, fromAt: bell + 60, fromDay: day }), sale({ from: 110, fromAt: bell - 60, fromDay: day })].map((s) => made({ sold: [s] }))).toEqual([180, -180, 100, 180])
    expect(made({ sold: [sale({ at: bell - 60 }), sale({ at: null }), sale({ day: '2026-12-17' }), sale({ symbol: 'ZZZ' })] })).toBe(0)
  })
  it('bought then: from its fill to what it stands at', () => {
    const p = { symbol: 'AAA', side: 'Long', shares: 10, entryPrice: 80, entryDate: '2026-12-01', source: 'broker', brokerPrice: 102, openedInSession: [{ shares: 4, price: 100, at: later, day }] }
    const by = (o) => made({ positions: [{ ...p, ...o }], preferBroker: true })
    expect([by(), by({ side: 'Short' }), by({ openedInSession: [{ shares: 4, price: 100, at: bell - 60, day }] }), by({ openedInSession: undefined })]).toEqual([8, -8, 0, 0])
  })
})

/** A coin's row as the server writes it (api/services/crypto_rows.py): `day_close` is its price of now. */
const coin = (price, prev_close) => ({ asset_class: 'crypto', price, prev_close, day_close: price, market_session: 'regular', ext_price: null, ext_session: null })

describe('a coin that was bought on Friday evening and sold on Saturday, on Sunday', () => {
  standAt('2026-12-20T17:00:00Z')
  it('is in no "Today" any more, and so the line does not stand lower at Friday\'s close for it', () => {
    const at = (iso) => Date.parse(iso) / 1000
    const sold = [{ symbol: 'BTCUSD', side: 'Long', shares: 10, from: 100, fromAt: at('2026-12-18T23:00:00Z'), fromDay: '2026-12-18', to: 120, at: at('2026-12-19T17:00:00Z'), day: '2026-12-21' }]
    const prices = { BTCUSD: coin(120, 119) }
    expect(madeAfter(at('2026-12-18T21:00:00Z'), { positions: [], sold, prices, session: '2026-12-18' })).toBe(0)
  })
})

describe('a coin that was sold on Saturday, on Saturday', () => {
  standAt('2026-12-19T17:30:00Z')
  const at = (iso) => Date.parse(iso) / 1000
  const prices = { BTCUSD: coin(121, 119) }
  it.each([
    ['held for long', { from: null, fromAt: null, fromDay: null }],
    ['bought on Friday evening', { from: 100, fromAt: at('2026-12-18T23:00:00Z'), fromDay: '2026-12-18' }],
  ])('%s: it counts from London\'s close on Friday, as in "Today"', (_how, o) => {
    const sold = [{ symbol: 'BTCUSD', side: 'Long', shares: 10, to: 120, at: at('2026-12-19T17:00:00Z'), day: '2026-12-21', ...o }]
    expect(madeAfter(at('2026-12-18T21:00:00Z'), { positions: [], sold, prices, session: '2026-12-18' })).toBeCloseTo(10, 6)
  })
  it('sold at 19:30 on Friday, when it was Saturday in London, it does so too, wherever it stands by now', () => {
    const sold = [{ symbol: 'BTCUSD', side: 'Long', shares: 10, from: null, fromAt: null, fromDay: null, to: 120, at: at('2026-12-19T00:30:00Z'), day: '2026-12-18' }]
    for (const now of [120, 130, 90]) expect(madeAfter(at('2026-12-18T21:00:00Z'), { positions: [], sold, prices: { BTCUSD: coin(now, 119) }, session: '2026-12-18' })).toBeCloseTo(10, 6)
  })
})

describe('a coin that was sold on Friday at 17:00, that evening', () => {
  standAt('2026-12-18T23:00:00Z')
  it('nobody knows what it had made by the close, and nothing is taken off the line for it, wherever it stands by now', () => {
    const at = (iso) => Date.parse(iso) / 1000
    const sold = [{ symbol: 'BTCUSD', side: 'Long', shares: 10, from: null, fromAt: null, fromDay: null, to: 120, at: at('2026-12-18T22:00:00Z'), day: '2026-12-18' }]
    for (const now of [120, 130, 90]) expect(madeAfter(at('2026-12-18T21:00:00Z'), { positions: [], sold, prices: { BTCUSD: coin(now, 119) }, session: '2026-12-18' })).toBe(0)
  })
})

describe('bought in the evening, at the broker\'s own price and not at ours', () => {
  standAt('2026-12-29T02:00:00Z')
  it('stands at it', () => {
    const bell = Date.parse('2026-12-28T21:00:00Z') / 1000
    const bought = { symbol: 'AAA', side: 'Long', shares: 10, entryPrice: 101, entryDate: '2026-12-28T22:00:00Z', source: 'broker', brokerPrice: 102, brokerPricePrev: 100,
      brokerPriceSession: '2026-12-28', brokerPrevSession: '2026-12-24', openedInSession: [{ shares: 10, price: 101, at: bell + 3600, day: '2026-12-28' }] }
    const prices = { AAA: { price: 102, prev_close: 100, change_pct: 2, ext_price: 103.5, ext_session: 'post_market', day_close: 102 } }
    expect(madeAfter(bell, { positions: [bought], prices, session: '2026-12-28', preferBroker: true })).toBeCloseTo(10, 6)
  })
})

describe('⛔ a coin in the evening: its whole day is in "Today" at the bell already', () => {
  standAt('2026-12-16T23:00:00Z')
  // Wednesday, 18:00. 10 AAA made $30 by the bell and $10 since; one coin stood at 1,000 until 16:30, then at 1,050, and at 1,100 since 17:00.
  const at = (clock, day = '2026-12-16') => Date.parse(`${day}T${clock}:00-05:00`) / 1000
  const barsAt = (...list) => list.map(([clock, c]) => ({ t: at(clock), l: c - 1, h: c + 1, c }))
  const barsOf = { AAA: barsAt(['09:30', 101], ['15:55', 103], ['16:30', 103], ['17:00', 104], ['17:55', 104]), BTCUSD: barsAt(['09:30', 1000], ['15:55', 1000], ['16:30', 1050], ['17:00', 1100], ['17:55', 1100]) }
  const prices = { AAA: { price: 103, prev_close: 100, change_pct: 3, day_close: 103, market_session: 'post_market', ext_session: 'post_market', ext_price: 104 }, BTCUSD: { price: 1100, prev_close: 1000, change_pct: 10, day_close: 1100, market_session: 'regular', asset_class: 'crypto' } }
  const AAA = { symbol: 'AAA', side: 'Long', shares: 10 }, BTC = { symbol: 'BTCUSD', side: 'Long', shares: 1 }
  const sale = (o) => ({ ...BTC, from: null, fromAt: null, fromDay: null, to: 1100, at: at('17:00'), day: '2026-12-16', ...o })
  const made = (held, sold, atClose, all) => lineOfTheDay(buildIntradayEquitySeries(holdingsOfTheDay({ positions: held, sold, barsOf, prices, session: '2026-12-16' }, { evening: true })),
    { value: 10000, made: all, close: at('16:00'), atClose, now: at('18:00') }).filter((p) => p.t >= at('15:55')).map((p) => Math.round(p.value - 10000 + all))

  it('held, and sold at 17:00: after the bell the line goes with the stock alone. It said +$230 where the account never stood', () => {
    expect(made([AAA, BTC], [], 130, 140)).toEqual([130, 130, 140, 140, 140])
    expect(made([AAA], [sale()], 130, 140)).toEqual([130, 130, 140, 140, 140])
  })
  it('bought after the bell it has only the evening, held or sold again', () => {
    const bars = (held, sold) => holdingsOfTheDay({ positions: held, sold, barsOf, prices, session: '2026-12-16' }, { evening: true }).at(-1).bars.filter((b) => b.t >= at('16:00')).map((b) => b.c)
    expect(bars([{ ...BTC, openedInSession: [{ shares: 1, price: 1040, at: at('16:32'), day: '2026-12-16' }] }], [])).toEqual([1050, 1100, 1100])
    expect(bars([], [sale({ from: 1040, fromAt: at('16:32'), fromDay: '2026-12-16' })])).toEqual([1050, 1100, 1100, 1100])
    expect(bars([], [sale()])).toEqual([])
  })
  it('on a half day the line goes on with it until 16:00; then its evening begins, and all of the coin is in the day', () => {
    const BTCUSD = [['12:55', 1000], ['14:00', 1050]].map(([clock, c]) => ({ t: at(clock, '2026-11-27'), l: c, h: c, c }))
    const bars = (now) => holdingsOfTheDay({ positions: [BTC], barsOf: { BTCUSD }, prices, session: '2026-11-27' }, now)[0].bars.map((b) => b.c)
    expect([bars({ bell: Infinity }), bars({ evening: true })]).toEqual([[1000, 1050], [1000]])
  })
})

// Wednesday, 16 December: 10 AAA made $30 by the bell and $5 since. One coin stood at 1,000 until 17:00 and at 1,100 until 19:15, when it went to 1,130.
// In London Thursday began at 19:00: of the coin "Today" has the $30 since then, and nothing of the $100 before.
describe('⛔ a coin whose own day has turned, in the evening from 19:00 in New York on', () => {
  standAt('2026-12-17T00:40:00Z')
  const session = '2026-12-16', at = (clock, day = session) => Date.parse(`${day}T${clock}:00-05:00`) / 1000
  const barsAt = (...list) => list.map(([clock, c]) => ({ t: at(clock), l: c, h: c, c }))
  const barsOf = { AAA: barsAt(['09:30', 101], ['12:00', 102], ['15:55', 103], ['17:00', 103.5], ['19:35', 103.5]), BTCUSD: barsAt(['09:30', 1000], ['12:00', 1000], ['15:55', 1000], ['17:00', 1100], ['19:00', 1100], ['19:15', 1130], ['19:35', 1130]) }
  const prices = { AAA: { price: 103, prev_close: 100, day_close: 103, market_session: 'post_market', ext_session: 'post_market', ext_price: 103.5 }, BTCUSD: coin(1130, 1100) }
  const AAA = { symbol: 'AAA', side: 'Long', shares: 10 }, BTC = { symbol: 'BTCUSD', side: 'Long', shares: 1 }
  const sale = { ...BTC, from: null, fromAt: null, fromDay: null, to: 1130, at: at('19:15'), day: session }
  const line = (positions, sold, now, day) => lineOfTheDay(buildIntradayEquitySeries(holdingsOfTheDay({ positions, sold, barsOf, prices, session }, { coinDay: '2026-12-17', ...now })), { value: 10000 + day.made, close: at('16:00'), ...day })
    .slice(1).map((p) => `${new Date(p.t * 1000 - 5 * 3600_000).toISOString().slice(11, 16)} ${Math.round(p.value - 10000)}`)

  it('held, or sold by now: nothing falls in the morning that did not fall, and the evening goes with the stock alone', () => {
    const wednesday = { made: 65, atClose: 60, now: at('19:40') }, seen = ['09:30 20', '12:00 40', '15:55 60', '17:00 65', '19:35 65', '19:40 65']
    expect(line([AAA, BTC], [], { evening: true }, wednesday)).toEqual(seen)
    expect(line([AAA], [sale], { evening: true }, wednesday)).toEqual(seen)
  })
  it('sold then, on a day when no evening is said beside "Today": it stands in the evening since London\'s midnight, and the stock\'s evening does not', () => {
    expect(line([AAA], [sale], {}, { made: 60, atClose: 30 })).toEqual(['09:30 10', '12:00 20', '15:55 30', '19:00 30', '19:15 60', '19:35 60'])
  })
  it('an account of coins alone keeps its day, also beside one that was bought after the bell', () => {
    const times = (held, now, day) => line(held, [], now, { now: at('19:40'), ...day }).map((p) => p.slice(0, 5)), by = ['09:30', '12:00', '15:55']
    expect(times([BTC], {}, { made: 30 })).toEqual([...by, '19:40'])
    const more = { ...BTC, openedInSession: [{ shares: 1, price: 1100, at: at('17:01'), day: session }] }
    expect(times([BTC, more], { evening: true }, { made: 60, atClose: 30 })).toEqual([...by, '17:00', '19:00', '19:15', '19:35', '19:40'])
  })
  // Bought at 10:00 at 1,000, at 1,200 since noon: until midnight in New York "Today" has the $200 since its fill.
  it('one that was bought in this session and is still held counts from its fill as before: it rose at noon, and not all day', () => {
    const own = barsAt(['09:30', 990], ['10:00', 1000], ['12:00', 1200], ['15:55', 1200], ['19:35', 1200]), held = { ...BTC, openedInSession: [{ shares: 1, price: 1000, at: at('10:02'), day: session }] }
    const seen = (coinDay) => lineOfTheDay(buildIntradayEquitySeries(holdingsOfTheDay({ positions: [AAA, held], barsOf: { ...barsOf, BTCUSD: own }, prices: { ...prices, BTCUSD: coin(1200, 1200) }, session }, { evening: true, coinDay })),
      { value: 10235, made: 235, atClose: 230, close: at('16:00'), now: at('19:40') }).map((p) => Math.round(p.value - 10000))
    expect(seen('2026-12-17')).toEqual([0, 10, 10, 220, 230, 235, 235, 235])
    expect(seen('2026-12-17')).toEqual(seen(session))
  })
})

describe('what was sold in the session', () => {
  const at = (clock, day = '2026-12-18') => Date.parse(`${day}T${clock}:00-05:00`) / 1000
  const NVDA = [['09:30', 60.5], ['14:00', 61.5], ['14:05', 63], ['15:55', 64]].map(([clock, c]) => ({ t: at(clock), l: c - 0.3, h: c + 0.3, c }))
  const sold = (o) => ({ symbol: 'NVDA', side: 'Long', shares: 100, from: null, fromAt: null, fromDay: null, to: 62, at: at('14:02'), day: '2026-12-18', ...o })
  const line = (sold, { positions = [], barsOf = { NVDA } } = {}) => lineOfTheDay(buildIntradayEquitySeries(holdingsOfTheDay({
    positions, sold, barsOf, prices: { NVDA: { price: 64, prev_close: 60 } }, session: '2026-12-18' })), { value: 10000, close: at('16:00') }).map((p) => Math.round(p.value))

  it('goes with its stock until its sale, and stands at what it brought from then on', () => {
    expect(line([sold()])).toEqual([9800, 9850, 10000, 10000, 10000])
  })
  it('bought in the session too it begins at its fill', () => {
    expect(line([sold({ from: 61.2, fromAt: at('14:01'), fromDay: '2026-12-18', at: at('14:07') })])).toEqual([9920, 9950, 10000, 10000])
    expect(line([sold({ from: 61.2, fromAt: at('14:01'), fromDay: '2026-12-18' })])).toEqual([9920, 10000, 10000, 10000])      // in and out within five minutes
  })
  it('sold in the night before, its gain is there when the day begins', () => {
    expect(line([sold({ at: at('21:00', '2026-12-17') })])).toEqual([9800, 10000, 10000, 10000, 10000])
  })
  it('only the day is known: at the first bar at its price, else at the end', () => {
    expect(line([sold({ at: null, to: 63.1 })])).toEqual([9690, 9740, 9840, 10000, 10000])
    expect(line([sold({ at: null, to: 58 })]).slice(-2)).toEqual([10500, 10000])
  })
  it('a stock whose bars were not read steps to its price', () => {
    const other = { symbol: 'AMD', side: 'Long', shares: 1 }, AMD = NVDA.map((b) => ({ ...b, c: 10 }))
    expect(line([sold()], { positions: [other], barsOf: { AMD } })).toEqual([9800, 9800, 10000, 10000, 10000])
  })
  it('a short one is bought back', () => {
    expect(line([sold({ side: 'Short', to: 59 })])).toEqual([9900, 9850, 10000, 10000, 10000])
  })
  it('changes what the day is made of', () => {
    expect(bookOf([], [], [sold()])).not.toBe(bookOf([], [], [sold({ shares: 50 })]))
    expect(bookOf([], [], undefined)).toBe(bookOf([]))
  })
})

describe('the line as it is drawn', () => {
  // 10 shares: 95 the evening before, 102 at 15:55, 120 in the evening. Beside them the account holds $1,000 in cash.
  const CLOSE = Date.parse('2026-12-18T21:00:00Z') / 1000
  const OPEN = CLOSE - 23400
  const points = buildIntradayEquitySeries([{ shares: 10, start: 95, bars: bars([OPEN, 100], [CLOSE - 300, 102], [CLOSE + 7200, 120]) }])
  const values = (line) => line.map((p) => p.value)
  const cents = (line) => line.map((p) => Math.round(p.value * 100) / 100)

  it('at night and at weekends it ends with the session, as "Today" does', () => {
    const line = lineOfTheDay(points, { value: 2020, made: 70, close: CLOSE })
    expect(values(line)).toEqual([1950, 2000, 2020])
    expect(line.at(-1).t).toBe(CLOSE - 300)
  })
  it('with the evening said beside "Today" it has the evening too, and at the close what "Today" says', () => {
    expect(values(lineOfTheDay(points, { value: 2200, made: 250, close: CLOSE, atClose: 70 }))).toEqual([1950, 2000, 2020, 2200])
  })
  it('without a bar by day the evening begins at what "Today" says: the day is no step at its end', () => {
    const late = buildIntradayEquitySeries([{ shares: 10, start: 100, bars: bars([CLOSE + 3600, 100], [CLOSE + 3900, 100], [CLOSE + 4200, 101], [CLOSE + 4500, 101]) }])
    expect(values(lineOfTheDay(late, { value: 2210, made: 210, options: 200, atClose: 200, close: CLOSE, now: CLOSE + 4900 }))).toEqual([2000, 2200, 2200, 2210, 2210, 2210])
  })
  it('and a note of the evening goes on from there: the $200 a coin had made before its own day turned are no hump in it', () => {
    const at = CLOSE + 1800, late = buildIntradayEquitySeries([{ shares: 10, start: 103, bars: bars([at, 103]) }]), seen = [1, 2, 3].map((i) => [at / 300 + i, 210, 0, at + 300 * i + 290, 10])
    expect(values(lineOfTheDay(late, { value: 1040, made: 10, atClose: 0, close: CLOSE, readAt: at + 200, now: at + 1500, seen }))).toEqual([1030, 1030, 1040, 1040, 1040, 1040])
  })
  it('what the options made grows evenly from 9:30 to the close, and not in the evening: here $300', () => {
    expect(cents(lineOfTheDay(points, { value: 2320, made: 370, options: 300, optionsFrom: OPEN, close: CLOSE }))).toEqual([1950, 2003.85, 2320])
    expect(cents(lineOfTheDay(points, { value: 2500, made: 550, options: 300, optionsFrom: OPEN, close: CLOSE, atClose: 370 }))).toEqual([1950, 2003.85, 2320, 2500])
  })
  it('the options made nothing before they could trade: not before 9:30, and not before they were bought', () => {
    // the shares stand at +$50 from 8:00 on
    const flat = buildIntradayEquitySeries([{ shares: 10, start: 95, bars: bars([OPEN - 5400, 100], [OPEN - 300, 100], [OPEN, 100], [CLOSE - 11700, 100], [CLOSE - 300, 100]) }])
    const line = (o) => cents(lineOfTheDay(flat, { value: 2200, made: 250, options: 200, close: CLOSE, ...o }))
    expect(line({ optionsFrom: OPEN })).toEqual([1950, 2000, 2000, 2002.56, 2102.56, 2200])
    expect(line({ optionsFrom: CLOSE - 7200 })).toEqual([1950, 2000, 2000, 2000, 2000, 2200])                     // bought at 14:00
  })
  it('what was noted of the options stays true when the bars are read once more: $200 in the first five minutes, and $300 in all', () => {
    const noon = CLOSE - 14400
    const flat = buildIntradayEquitySeries([{ shares: 10, start: 95, bars: bars([OPEN - 300, 100], [OPEN, 100], [OPEN + 300, 100], [noon - 300, 100], [noon + 3600, 100]) }])
    const seen = [[OPEN, 250, 200], [OPEN + 300, 252, 202], [noon - 300, 290, 240]].map(([t, had, part]) => [t / 300, had, part])
    // away from 12:00 to 13:00, and back
    expect(cents(lineOfTheDay(flat, { value: 2300, made: 350, options: 300, optionsFrom: OPEN, close: CLOSE, seen, readAt: noon + 3720, now: noon + 3720 })))
      .toEqual([1950, 2000, 2200, 2202, 2240, 2300, 2300])
  })
  it('what else the bars lack came after they were read while the market trades: it is the end of the line, and moves nothing before it', () => {
    expect(values(lineOfTheDay(points, { value: 2120, made: 170, close: CLOSE, readAt: CLOSE - 240, now: CLOSE - 120 }))).toEqual([1950, 2000, 2020, 2120])
  })
  it('once the session is over it was there all day, and is spread: no jump at 3:55 PM from the broker’s own prices', () => {
    const fund = { value: 2120, made: 170, close: CLOSE }                                                          // $100 that no bar tells of
    expect(values(lineOfTheDay(points, fund))).toEqual([1950, 2050, 2120])
    expect(values(lineOfTheDay(points, { ...fund, readAt: CLOSE + 5400 }))).toEqual([1950, 2050, 2120])
    expect(values(lineOfTheDay(points, { ...fund, value: 2300, made: 350, atClose: 170 }))).toEqual([1950, 2050, 2120, 2300])
    // left open since 9:31: three points after the start, a third of it each
    const read = buildIntradayEquitySeries([{ shares: 10, start: 95, bars: bars([OPEN, 101]) }])
    const seen = [[OPEN, 60], [CLOSE - 600, 65], [CLOSE - 300, 70]].map(([t, had]) => [t / 300, had])
    expect(cents(lineOfTheDay(read, { value: 2050, made: 100, close: CLOSE, seen, readAt: OPEN + 60 }))).toEqual([1950, 2020, 2035, 2050])
  })
  it('opened in the evening, two stocks go as their bars say, and the line ends where the evening stands', () => {
    const evening = [0, 1800, 3600, 5400].map((s) => CLOSE + s)
    const both = buildIntradayEquitySeries([
      { shares: 10, start: 95, bars: bars([CLOSE - 300, 102], ...evening.map((t, k) => [t, 102 + k])) },
      { shares: 10, start: 48, bars: bars([CLOSE - 300, 50], ...evening.map((t, k) => [t, 50 - (5 * k) / 3])) },
    ])
    const line = lineOfTheDay(both, { value: 2070, made: 70, close: CLOSE, atClose: 90, readAt: CLOSE + 5460, now: CLOSE + 5520 })
    expect(cents(line)).toEqual([2000, 2090, 2090, 2083.33, 2076.67, 2070, 2070])
  })
  it('what comes in the evening after the page was opened changes nothing of the evening before it: a company’s results', () => {
    const evening = buildIntradayEquitySeries([{ shares: 10, start: 95, bars: bars([CLOSE - 300, 102], [CLOSE + 1800, 104], [CLOSE + 3600, 103], [CLOSE + 5400, 105]) }])
    const seen = [[(CLOSE + 5400) / 300, -430]]                                                                      // opened at 17:31, and at 17:33 it fell by a half
    expect(values(lineOfTheDay(evening, { value: 1510, made: -440, close: CLOSE, atClose: 70, seen, readAt: CLOSE + 5460, now: CLOSE + 5760 })))
      .toEqual([1950, 2020, 2040, 2030, 1520, 1510])
  })
  it('an evening that came back to the close is drawn as it was, though the official close stands 10 cents over the last trade', () => {
    const back = buildIntradayEquitySeries([{ shares: 10, start: 95, bars: bars([CLOSE - 300, 102], [CLOSE + 1200, 110], [CLOSE + 3600, 102.05]) }])
    expect(cents(lineOfTheDay(back, { value: 2020.5, made: 70.5, close: CLOSE, atClose: 71, readAt: CLOSE + 3900, now: CLOSE + 3960 }))).toEqual([1950, 2021, 2101, 2021.5, 2020.5])
  })
  it('what the night brings after the evening’s last bar leaves the day as "Today" says it', () => {
    const night = { value: 2100, made: 150, close: CLOSE, atClose: 70, readAt: CLOSE + 21600 }
    expect(values(lineOfTheDay(points, { ...night, now: CLOSE + 21600 }))).toEqual([1950, 2000, 2020, 2200, 2100])
    expect(values(lineOfTheDay(points, night))).toEqual([1950, 2000, 2020, 2100])
  })
  it('of a bar that was read to its end, its own close counts, and not what was noted before the page went to sleep in it', () => {
    const seen = [[(CLOSE - 300) / 300, 40]]                                                                       // at 15:56; at the close it was $70
    const line = (readAt) => values(lineOfTheDay(points, { value: 2200, made: 250, close: CLOSE, atClose: 70, seen, readAt, now: CLOSE + 7500 }))
    expect(line(CLOSE + 7500)).toEqual([1950, 2000, 2020, 2200, 2200])
  })
  it('where nobody knows the close before, there is no telling which bar it belongs to: then it is spread', () => {
    const unknown = buildIntradayEquitySeries([{ shares: 10, bars: bars([CLOSE - 23400, 100], [CLOSE - 300, 102]) }])
    expect(values(lineOfTheDay(unknown, { value: 2050, made: 50, close: CLOSE }))).toEqual([2000, 2015, 2050])
  })
  it('left open over the close, what "Today" says stands at the close, and not at the bar that was read last', () => {
    const read = buildIntradayEquitySeries([{ shares: 10, start: 95, bars: bars([CLOSE - 23400, 101]) }])            // opened at 9:31
    const seen = [[-23400, 60], [-600, 65], [-300, 70], [0, 90]].map(([s, had]) => [(CLOSE + s) / 300, had])
    expect(values(lineOfTheDay(read, { value: 2040, made: 90, close: CLOSE, atClose: 70, seen, now: CLOSE + 320 }))).toEqual([1950, 2010, 2015, 2020, 2040, 2040])
  })
  it('before the evening has its first bar, the day still ends at what "Today" says', () => {
    const day = buildIntradayEquitySeries([{ shares: 10, start: 95, bars: bars([CLOSE - 23400, 100], [CLOSE - 300, 102]) }])
    expect(values(lineOfTheDay(day, { value: 2050, made: 100, close: CLOSE, atClose: 70, now: CLOSE + 120 }))).toEqual([1950, 2000, 2020, 2050])
  })
  // The page was opened after the bell, when "Today" said $10; by now it says $110, for a coin went up by $100 at 17:00.
  it('left open in the evening, its notes go on from what "Today" says now: a coin moves all of the day, and not the evening', () => {
    const read = buildIntradayEquitySeries([{ shares: 10, start: 95, bars: bars([CLOSE - 300, 96], [CLOSE, 96.5]) }]), t = (minutes) => CLOSE + minutes * 60
    const seen = [[5, 15, 5], [10, 16, 6], [60, 117, 7]].map(([m, had, evening]) => [t(m) / 300, had, 0, t(m) + 240, evening]), now = { value: 3118, made: 118, atClose: 110, close: CLOSE, readAt: t(4), now: t(70) }
    expect(lineOfTheDay(read, { ...now, seen }).slice(1).map((p) => p.value - 3000)).toEqual([110, 115, 115, 116, 117, 118])
    // opened by day it has what was seen then: there the coin is where it was
    expect(lineOfTheDay(read.slice(0, 2), { ...now, readAt: t(-1), seen: [[t(-5) / 300, 10, 0, t(-1), null], ...seen] }).slice(1).map((p) => p.value - 3000)).toEqual([10, 15, 16, 117, 118])
  })
  it('bought in the evening, it has only the evening: here $30, after $10 that an option made by day', () => {
    const night = buildIntradayEquitySeries([{ shares: 10, start: 101, bars: bars([CLOSE + 1800, 103], [CLOSE + 3600, 104]) }])
    expect(values(lineOfTheDay(night, { value: 2050, made: 40, close: CLOSE, atClose: 10 }))).toEqual([2010, 2040, 2050])
    expect(values(lineOfTheDay(night, { value: 2056, made: 46, close: CLOSE, atClose: 10 }))).toEqual([2010, 2043, 2056])       // $6 that no bar tells of
  })
  it('on a losing day it falls, also when the shares’ own bars rose', () => {
    expect(cents(lineOfTheDay(points, { value: 1990, made: -20, options: -90, optionsFrom: OPEN, close: CLOSE }))).toEqual([2010, 2058.85, 1990])
  })
  it('while the market trades it ends now, and a page left open goes on with what it has shown since', () => {
    const read = buildIntradayEquitySeries([{ shares: 10, start: 95, bars: bars([3000, 100], [3300, 102]) }])
    const seen = [[14, 55], [11, 72], [13, 60], [12, 80]]                        // slot 14 is running
    expect(lineOfTheDay(read, { value: 2005, made: 55, seen, readAt: 3480, now: 4290 }).map((p) => [p.t, p.value]))
      .toEqual([[2999, 1950], [3000, 2000], [3300, 2022], [3600, 2030], [3900, 2010], [4290, 2005]])
    const again = buildIntradayEquitySeries([{ shares: 10, start: 95, bars: bars([3000, 100], [3300, 102], [3600, 103], [3900, 101]) }])
    expect(lineOfTheDay(again, { value: 2005, made: 55, seen, now: 4290 }).map((p) => p.t)).toEqual([2999, 3000, 3300, 3600, 3900, 4290])
  })
  it('what it has shown is noted once every five minutes, and another account or session begins anew', () => {
    const notes = dayNotes(), look = (key, from, to, made, options) => { for (let t = from; t <= to; t += 60) notes.put(key, t, { made, options }) }
    look('a|friday', 3480, 3600, 10); look('a|friday', 3660, 3840, 12); look('a|friday', 3900, 3960, 15, 4)
    expect(notes.seen('a|friday')).toEqual([[12, 12, 0, 3840, null], [13, 15, 4, 3960, null]])
    expect(notes.seen('b|friday')).toEqual([])
    look('b|friday', 3900, 4020, 7)
    expect([notes.seen('b|friday'), notes.seen('a|friday')]).toEqual([[[13, 7, 0, 4020, null]], []])
  })
  it('a note of an evening counts only while one is said; where its price was missing for a minute, the note before it stands', () => {
    // The bell is at the start of slot 24, something bought after it has made $2 by then. An evening of $5 is said from slot 25 on, and not in slot 27.
    const notes = dayNotes(), seen = (...now) => notes.seen('a', ...now).map(([slot, had, , , evening]) => `${slot}: ${had} ${evening}`)
    for (let t = 6480; t <= 8640; t += 60) { const late = t < 7200 ? null : 2, evening = t < 7500 || Math.floor(t / 300) === 27 ? null : 5; notes.put('a', t, { made: 10 + (evening ?? late), evening, late }) }
    expect(seen(true)).toEqual(['22: 10 null', '23: 10 null', '24: 12 2', '25: 15 5', '26: 15 5', '27: 15 5', '28: 15 5'])
    expect(seen()).toEqual(['22: 10 null', '23: 10 null', '24: 12 null', '27: 12 null'])            // on Saturday
  })
  it('nothing is noted in the first two minutes, nor in the first two after a pause: the prices are still arriving', () => {
    const notes = dayNotes(), put = (t, made) => notes.put('a', t, { made }), at = () => notes.seen('a').map(([slot, had]) => `${slot}: ${had}`)
    put(3540, 0); put(3600, 30); expect(at()).toEqual([])
    put(3660, 50); expect(at()).toEqual(['12: 50'])
    put(3780, 52); expect(at()).toEqual(['12: 52'])                                                // one minute left out is no pause
    put(5400, 0); put(5460, 0); expect(at()).toEqual(['12: 52'])
    put(5520, 80); expect(at()).toEqual(['12: 52', '18: 80'])
  })
  it('so does another holding, fill or option; the order of the rows is none', () => {
    const held = [{ symbol: 'AAA', side: 'Long', shares: 10, entryPrice: 90, entryDate: '2026-12-01' }, { symbol: 'BBB', side: 'Long', shares: 5, entryPrice: 50, entryDate: '2026-12-18', entryEstimated: true }]
    const calls = [{ id: 'o1', netEntry: 600 }], book = bookOf(held, calls)
    expect(bookOf([...held].reverse(), [...calls])).toBe(book)
    const others = [[held.slice(1), calls], [[{ ...held[0], shares: 4 }, held[1]], calls], [[held[0], { ...held[1], entryPrice: 51, entryEstimated: false }], calls], [held, []], [held, [{ id: 'o1', netEntry: 300 }]]]
    for (const [p, o] of others) expect(bookOf(p, o)).not.toBe(book)
  })
  it('without a figure for the day it keeps the bars’ own course and ends at the value', () => {
    expect(values(lineOfTheDay(points, { value: 2020, close: CLOSE }))).toEqual([1950, 2000, 2020])
  })
  it('without a bar of the session there is no line', () => {
    expect(lineOfTheDay(null, { value: 2020, made: 70 })).toEqual([])
    expect(lineOfTheDay(points, { value: 2020, made: 70, close: CLOSE - 23400 })).toEqual([])
  })
})

// Whole days, made up by the minute: two stocks, one of them sold short, and an option that moves evenly from 9:30 to the close. The page is
// opened at any time, sleeps, and is looked at again. Every point of the line must be what the account was worth in those five minutes.
describe('the line is what the account was worth', () => {
  const FOUR = Date.parse('2026-12-18T09:00:00Z') / 1000, OPEN = FOUR + 330 * 60, CLOSE = FOUR + 720 * 60, EIGHT = FOUR + 960 * 60
  const dice = (seed) => () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647 }
  function dayOf(roll) {
    const walk = (from) => { const p = [from]; for (let m = 1; m <= 960; m += 1) p.push(p[m - 1] + (roll() - 0.5) * 0.3 + (roll() < 0.004 ? (roll() - 0.5) * 12 : 0)); return p }
    const stocks = [{ shares: 40, p: walk(100) }, { shares: -25, p: walk(60) }], gain = (roll() - 0.5) * 2000
    const minute = (t) => Math.max(0, Math.min(960, Math.round((t - FOUR) / 60)))
    const options = (t) => gain * Math.max(0, Math.min(1, (t - OPEN) / (CLOSE - OPEN)))
    const made = (t) => stocks.reduce((sum, s) => sum + s.shares * (s.p[minute(t)] - s.p[0]), 0) + options(t)
    const read = (at) => buildIntradayEquitySeries(stocks.map((s) => ({
      shares: s.shares, start: s.p[0], bars: Array.from({ length: Math.floor((Math.min(at, EIGHT - 1) - FOUR) / 300) + 1 }, (_, k) => ({ t: FOUR + k * 300, c: s.p[minute(Math.min(at, FOUR + k * 300 + 300))] })),
    })))
    return { options, made, read }
  }
  /** The page from `opened` to `at`, asleep in between from `slept` to `woke`: what its card hands over. */
  function page(day, { opened, slept, woke, at, off = 0, night = null }) {
    const notes = dayNotes()
    let readAt = opened, before = opened
    for (let t = opened; t <= at; t += 60) {
      if (t > slept && t < woke) continue
      if (Math.floor(t / 300) - Math.floor(before / 300) > 2) readAt = t
      before = t
      if (t < EIGHT) notes.put('a', t, { made: day.made(t), options: day.options(t) })
    }
    const shut = at >= EIGHT && night == null, evening = at >= CLOSE && !shut, made = shut ? day.made(CLOSE) + off : day.made(at) + (night ?? 0)
    return lineOfTheDay(day.read(readAt), {
      value: 50_000 + made, made, options: day.options(at), optionsFrom: OPEN, close: CLOSE, atClose: evening ? day.made(CLOSE) : null,
      seen: notes.seen('a'), readAt, now: shut ? null : at,
    })
  }
  /** Left open over the close, the page saw the minute before it; what the last minute brought is spread with the rest. */
  const lastMinute = (day, { opened, at }) => 0.01 + (at >= EIGHT && opened < CLOSE ? Math.abs(day.made(CLOSE) - day.made(CLOSE - 60)) : 0)
  const minuteFrom = (roll, from, to) => from + Math.floor((roll() * (to - from)) / 60) * 60
  const farthest = (day, line, off = 0) => Math.max(...line.slice(1, -1).map((p, i) => {
    const was = [0, 1, 2, 3, 4, 5].map((m) => day.made(Math.min(p.t + m * 60, p.t < CLOSE ? CLOSE : EIGHT))), v = p.value - 50_000 - (off * (i + 1)) / (line.length - 1)
    return Math.max(Math.min(...was) - v, v - Math.max(...was))
  }))

  it.each(Array.from({ length: 40 }, (_, i) => [i + 1]))('made-up day %i', (seed) => {
    const roll = dice(seed * 7919), day = dayOf(roll)
    for (let n = 0; n < 12; n += 1) {
      const opened = minuteFrom(roll, FOUR + 600, EIGHT - 600), at = minuteFrom(roll, opened, EIGHT + 7200), slept = minuteFrom(roll, opened, at), woke = n % 2 ? minuteFrom(roll, slept, at) : slept
      const line = page(day, { opened, slept, woke, at }), when = JSON.stringify([opened, slept, woke, at].map((t) => new Date(t * 1000).toISOString().slice(11, 16)))
      expect(line[0].value, when).toBeCloseTo(50_000, 6)
      expect(line.every((p, i) => !i || p.t > line[i - 1].t), when).toBe(true)
      expect(farthest(day, line), when).toBeLessThan(lastMinute(day, { opened, at }))
    }
  })
  it('in a night with trading the day and the evening stay what they were, and the line goes on to now', () => {
    const roll = dice(815), day = dayOf(roll), at = EIGHT + 7200
    for (const opened of [FOUR + 3600, OPEN + 60, CLOSE - 180, CLOSE + 5460, EIGHT + 3600]) for (const night of [-250, 400]) {
      const line = page(day, { opened, slept: opened, woke: opened, at, night })
      expect(farthest(day, line), String(opened)).toBeLessThan(0.01)
      expect(line.at(-1)).toEqual({ t: at, value: 50_000 + day.made(EIGHT) + night })
    }
  })
  it('the broker’s own prices at night, $300 from ours: no step anywhere, whenever the page was opened', () => {
    const roll = dice(4711), day = dayOf(roll)
    for (const opened of [FOUR + 3600, OPEN + 60, CLOSE - 7200, CLOSE - 180, CLOSE + 5460, EIGHT + 3600]) {
      expect(farthest(day, page(day, { opened, slept: opened, woke: opened, at: EIGHT + 7200, off: 300 }), 300), String(opened)).toBeLessThan(lastMinute(day, { opened, at: EIGHT + 7200 }))
    }
  })
})
