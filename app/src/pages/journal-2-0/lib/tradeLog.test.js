// The trade log's figures: what a row shows and sorts by, what the trades come to together, and which finished options a filter adds.
import { describe, expect, it } from 'vitest'
import { sortRows } from '../../../lib/presentation/dataGrid/gridSort'
import { standAt } from '../../../testing/clock'
import {
  FORMER_TRADE_DEFAULTS, PRIVATE_TRADE_COLUMNS, SPARE_TRADE_COLUMNS, TRADE_COLUMNS, TRADES_SORT, closedLast, everyMatch, netOf, noRWords, optionInScope, tradeInScope, tradeDays, tradeFigures, tradeTotals,
} from './tradeLog'
import { optionClosedToRow } from './optionCalcs'

standAt('2026-12-28T15:00:00Z')

const KEYS = TRADE_COLUMNS.map((c) => c.key)

describe('one row', () => {
  it('what it made is after fees; a trade from before fees were kept has the one number', () => {
    expect(netOf({ pnlDollar: 100, pnlDollarNet: 97.5 })).toBe(97.5)
    expect(netOf({ pnlDollar: 100, pnlDollarNet: 0 })).toBe(0)
    expect(netOf({ pnlDollar: 100, pnlDollarNet: null })).toBe(100)
    expect(netOf({})).toBeNull()
  })
  it('a stop of 0 and a stop at the entry are both "no stop", and no fees is not a fee of zero', () => {
    const stop = (originalStop) => tradeFigures({ entryPrice: 50, originalStop }).originalStop
    expect([stop(0), stop(50), stop(null), stop(48)]).toEqual([null, null, null, 48])
    expect([tradeFigures({ fees: 0 }).fees, tradeFigures({ fees: 1.5 }).fees]).toEqual([null, 1.5])
  })
  it('the result is a word, and one the server does not know is nothing rather than a guess', () => {
    expect(['Win', 'Loss', 'BE', 'Other', null].map((result) => tradeFigures({ result }).result)).toEqual(['Win', 'Loss', 'Breakeven', null, null])
  })
  it('every column has its figure, so none can sort by something it does not show', () => {
    expect(Object.keys(tradeFigures({})).sort()).toEqual([...KEYS].sort())
  })
  it('its days: once for a day trade', () => {
    expect(tradeDays({ entryDate: '2026-10-19', exitDate: '2026-10-23' })).toBe('Oct 19 – Oct 23')
    expect(tradeDays({ entryDate: '2026-10-19', exitDate: '2026-10-19' })).toBe('Oct 19')
    expect(tradeDays({ entryDate: null, exitDate: '2026-10-23' })).toBe('Oct 23')      // nobody knows when it was opened: it said "— – Oct 23"
    // Of another year: the year once, at the end. From January 1 on that is every trade of the year before.
    expect(tradeDays({ entryDate: '2025-12-29', exitDate: '2025-12-31' })).toBe('Dec 29 – Dec 31, 2025')
    expect(tradeDays({ entryDate: '2025-12-31', exitDate: '2025-12-31' })).toBe('Dec 31, 2025')
    expect(tradeDays({ entryDate: '2025-12-29', exitDate: '2026-01-05' })).toBe('Dec 29, 2025 – Jan 5')
  })
})

describe('the sort', () => {
  it('starts with the newest; a word goes A to Z first, a figure biggest first', () => {
    expect([TRADES_SORT.initialKey, TRADES_SORT.initialDir]).toEqual(['exitDate', 'desc'])
    // By the day it was closed: a position held for weeks stands first on the day it is sold. A trade's own page walks in the same order.
    const at = (id, entryDate, exitDate) => ({ id, entryDate, exitDate })
    const held = at('held', '2026-10-01', '2026-12-28'), quick = at('quick', '2026-12-23', '2026-12-24'), same = at('same', '2026-12-20', '2026-12-28')
    expect([quick, held, same].sort(closedLast).map((t) => t.id)).toEqual(['same', 'held', 'quick'])
    // Trades of one moment, in the server's order (filters.py `close_order`; tests/test_one_order_of_closed_trades.py sorts the same six): the one
    // opened later first, a share trade before an option trade, then the broker's own name of it, then the id.
    const day = '2026-12-28T00:00:00+00:00'
    const six = [
      { ...at('z', '2026-12-20', day), tradeRef: 'ext:a' }, { ...at('a', '2026-12-20', '2026-12-28'), tradeRef: 'ext:b' }, { ...at('m', '2026-12-21', day), isOption: true, tradeRef: 'id:m' },
      { ...at('k', '2026-12-20', day), isOption: true, tradeRef: 'ext:zz' }, { ...at('late', '2026-12-01', '2026-12-28T01:30:00Z'), tradeRef: 'id:late' }, { ...at('b', '2026-12-20', day), tradeRef: 'id:b' },
    ]
    expect(six.sort(closedLast).map((t) => t.id)).toEqual(['m', 'a', 'z', 'b', 'k', 'late'])      // late: the evening of the 27th in New York
    // one whose opening day is not known stands where it was first seen, as on the server (option_trades.py `first_seen`)
    const listed = { ...at('m', null, day), isOption: true, firstSeen: '2026-12-21', tradeRef: 'id:m' }
    expect([six[1], listed].sort(closedLast)[0]).toBe(listed)
    expect(TRADES_SORT.tiebreak({ of: six[1] }, { of: six[2] })).toBeLessThan(0)
    expect(KEYS.filter((k) => TRADES_SORT.defaultDirFor(k) === 'asc')).toEqual(['symbol', 'side', 'account', 'setup', 'result'])
    expect(KEYS.filter((k) => !TRADES_SORT.isNumeric(k))).toEqual(['symbol', 'side', 'account', 'entryDate', 'exitDate', 'setup', 'result'])
  })
  // By the letters of the stamp "16:30Z" stood after "15:00-05:00", which is hours later.
  it('a column of days goes by the moment, however the stamp is written, and a tie in it by the order of the log', () => {
    const early = { id: 'a', entryDate: '2026-12-01', exitDate: '2026-12-28T16:30:00Z' }
    const late = { id: 'b', entryDate: '2026-12-01', exitDate: '2026-12-28T15:00:00-05:00' }
    const same = { id: 'c', entryDate: '2026-12-02', exitDate: '2026-12-28T20:00:00Z', isOption: true }      // the moment of `late`
    const none = { id: 'd', entryDate: null, exitDate: null }
    expect([early, late, same].sort(closedLast).map((t) => t.id)).toEqual(['c', 'b', 'a'])
    const by = (key, dir) => sortRows([early, same, none, late].map((of) => ({ of, is: tradeFigures(of) })), { key, dir }, TRADES_SORT).map((r) => r.of.id).join('')
    expect([by('exitDate', 'desc'), by('exitDate', 'asc'), by('entryDate', 'desc'), by('entryDate', 'asc')]).toEqual(['cbad', 'acbd', 'cbad', 'bacd'])
  })
})

describe('the columns', () => {
  it('the symbol always stands, and is never given up for room; everything else can be', () => {
    expect(TRADE_COLUMNS.filter((c) => c.nonHideable).map((c) => c.key)).toEqual(['symbol'])
    expect(KEYS.filter((k) => !SPARE_TRADE_COLUMNS.includes(k))).toEqual(['symbol', 'exitDate', 'pnlDollarNet', 'rMultiple'])
    expect(SPARE_TRADE_COLUMNS.filter((k) => !KEYS.includes(k))).toEqual([])
  })
  it('size and money are the private ones', () => {
    expect([...PRIVATE_TRADE_COLUMNS].filter((k) => !KEYS.includes(k))).toEqual([])
    for (const k of ['entryPrice', 'exitPrice', 'originalStop', 'pnlPercent', 'rMultiple']) expect(PRIVATE_TRADE_COLUMNS.has(k), k).toBe(false)
  })
  it('a set this table once saved by itself names only columns it had', () => {
    for (const { order, hidden } of FORMER_TRADE_DEFAULTS) expect([...order, ...hidden].filter((k) => !KEYS.includes(k))).toEqual([])
  })
})

it('why none of them has an R is said for the kinds they are', () => {
  const [stock, option] = [{}, { isOption: true }]
  expect(noRWords([stock, stock])).toBe('None of them had a stop, so there is nothing to compare them with.')
  expect(noRWords([option, option])).toBe('An option trade has an R when you closed it in the Journal and its loss was limited.')
  expect(noRWords([stock, option])).toBe('A share trade has an R when it had a stop, an option trade when you closed it in the Journal and its loss was limited.')
})

describe('what they come to together', () => {
  const t = (result, pnlDollarNet, rMultiple = null) => ({ result, pnlDollarNet, pnlDollar: 999, rMultiple })
  it('a break-even trade is one of the trades and in the money, and neither won nor lost', () => {
    expect(tradeTotals([t('Win', 100, 2), t('Loss', -40, -1), t('BE', -3, 0)])).toEqual({ trades: 3, won: 1, decided: 2, net: 57, averageR: 1 / 3, withR: 3 })
  })
  it('the average R is of the trades that have one', () => {
    expect(tradeTotals([t('Win', 100, 2), t('Win', 50)])).toMatchObject({ averageR: 2, withR: 1 })
    expect(tradeTotals([t('Win', 50)])).toMatchObject({ averageR: null, withR: 0 })
  })
  it('nothing comes to nothing', () => expect(tradeTotals([])).toEqual({ trades: 0, won: 0, decided: 0, net: 0, averageR: null, withR: 0 }))
})

describe('what is asked for', () => {
  it('every match: the filter without its page', () => {
    expect(everyMatch({ limit: 50, offset: 100, symbol: 'NVDA', range: '30d' })).toEqual({ symbol: 'NVDA', range: '30d' })
    expect(everyMatch(null)).toEqual({})
  })
  const row = optionClosedToRow({ id: 'o1', underlying: 'NVDA', strategyType: 'long_call', setup: 'VCP', closedAt: '2026-10-05T20:00:00Z', legs: [{ strike: 140, expiration: '2027-01-15', qty: 1 }] })
  it('a finished option belongs by its symbol: what a page’s filter starts with, exactly what a board’s says', () => {
    expect([{}, { symbol: 'nv' }, { symbol: 'NVDA' }, { symbol: 'AAPL' }].map((s) => optionInScope(row, s))).toEqual([true, true, true, false])
    expect([{ symbol: 'NVD', exact: true }, { symbol: 'NVDA', exact: true }].map((s) => optionInScope(row, s))).toEqual([false, true])
  })
  it('and by the day it was closed, both ends included', () => {
    const on = (from, to) => optionInScope(row, { from, to })
    expect([on('2026-10-05', '2026-10-05'), on('2026-10-06', null), on(null, '2026-10-04'), on(null, null)]).toEqual([true, false, false, true])
  })
  it('the day is the one in New York: closed on a Friday evening it is Friday’s, though it is Saturday in Greenwich', () => {
    const late = { ...row, exitDate: '2026-10-10T01:30:00Z' }
    const on = (from, to) => optionInScope(late, { from, to })
    expect([on('2026-10-05', '2026-10-09'), on('2026-10-10', null)]).toEqual([true, false])
    // logged with a day and no time, it is stored at noon in New York; an expired one can be a day alone
    expect([{ ...row, exitDate: '2026-10-09T16:00:00Z' }, { ...row, exitDate: '2026-10-09' }].map((r) => optionInScope(r, { to: '2026-10-09' }))).toEqual([true, true])
  })
  it('and by its side and its setup, like a share trade; a mistake or a feeling it cannot carry', () => {
    const by = (scope) => optionInScope(row, scope)
    expect([by({ sides: ['Long'] }), by({ sides: ['Short'] }), by({ setups: ['Flag', 'VCP'] }), by({ setups: ['Flag'] }), by({ tags: ['fomo'] })]).toEqual([true, false, true, false, false])
    expect(by({ sides: [], setups: [], tags: [] })).toBe(true)
  })
})

describe('which share trades a filter shows, for a list that is already here', () => {
  const t = { symbol: 'NVDA', side: 'Short', setup: 'VCP', mistakeTags: ['late'], emotionTags: ['calm'], exitDate: '2026-10-10T01:30:00Z' }
  const by = (scope) => tradeInScope(t, scope)
  it('as the server picks them (filters.py trades_where): the start of the symbol, the side, the setup, any of its tags', () => {
    expect([{}, { symbol: ' nv ' }, { symbol: 'VDA' }, { sides: ['Short'] }, { sides: ['Long'] }, { setups: ['Flag', 'VCP'] }, { setups: ['Flag'] }].map(by)).toEqual([true, true, false, true, false, true, false])
    expect([{ tags: ['late'] }, { tags: ['calm', 'x'] }, { tags: ['x'] }, { sides: [], setups: [], tags: [] }].map(by)).toEqual([true, true, false, true])
    expect(tradeInScope({ symbol: 'NVDA' }, { tags: ['late'] })).toBe(false)
  })
  it('a symbol that is meant whole, as a board\'s is, finds only that one', () => {
    expect([{ symbol: 'NV', exact: true }, { symbol: 'nvda', exact: true }, { symbol: 'NVDAX', exact: true }, { symbol: null, exact: true }].map(by)).toEqual([false, true, false, true])
  })
  it('BRK.B and BRK-B are one stock, for shares and for an option put in by hand', () => {
    const asked = [{ symbol: 'BRK.B' }, { symbol: 'brk-' }, { symbol: 'BRK.B', exact: true }, { symbol: 'BRK-B', exact: true }, { symbol: 'BRK.A', exact: true }]
    const option = optionClosedToRow({ id: 'o2', underlying: 'BRK.B', strategyType: 'long_call', closedAt: '2026-10-05T20:00:00Z', legs: [] })
    expect(asked.map((s) => tradeInScope({ ...t, symbol: 'BRK-B' }, s))).toEqual([true, true, true, true, false])
    expect(asked.map((s) => optionInScope(option, s))).toEqual([true, true, true, true, false])
  })
  it('and by the trading day it was closed on', () => {
    expect([{ to: '2026-10-09' }, { from: '2026-10-10' }, { from: '2026-10-09', to: '2026-10-09' }].map(by)).toEqual([true, false, true])
    expect(tradeInScope({ ...t, exitDate: '2026-10-09T00:00:00Z' }, { from: '2026-10-09', to: '2026-10-09' })).toBe(true)      // a day typed without a time
  })
})


describe('a trade without a stop', () => {
  it('has none to show, whether it was logged without one or a broker reported none', () => {
    const stop = (entryPrice, originalStop) => tradeFigures({ entryPrice, originalStop }).originalStop
    expect([stop(126.0049, 126.005), stop(50, 0), stop(50, 49.9)]).toEqual([null, null, 49.9])
  })
})
