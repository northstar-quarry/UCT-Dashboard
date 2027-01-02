import { afterEach, describe, expect, it, vi } from 'vitest'
import { addedTo, addPatch, shownCols, brokerDays, buildBook, closedTodayMove, DEFAULT_COLUMNS, flagsOf, groupRows, monthWeeks, periodOf, pickedAccounts, realAccounts, sessionOf, shareRow, sortRows, totalOf, viewOf } from './portfolioModel'
import { combined, positionColumns } from './positionColumns'
import { writer } from './portfolioText'

const today = '2026-12-30'                       // a Wednesday
const typed = { id: 'm', name: 'Swing', balanceSource: 'manual', startingBalance: 10000 }
const broker = { id: 'b', name: 'Broker', balanceSource: 'broker', brokerTotalEquity: 20000, brokerCash: 18000 }
const pos = (o) => ({ id: 'p1', accountId: 'm', symbol: 'AAA', side: 'Long', shares: 10, entryPrice: 100, stopPrice: 90, entryDate: '2026-12-10', source: 'manual', ...o })
const trade = (o) => ({ id: 't1', accountId: 'm', symbol: 'BBB', side: 'Long', shares: 10, entryPrice: 50, exitPrice: 60, entryDate: '2026-12-01', exitDate: '2026-12-15', pnlDollar: 100, pnlDollarNet: 98, ...o })
const prices = { AAA: { price: 110, prev_close: 108, change_pct: 1.85 }, BBB: { price: 61, prev_close: 58 } }
const book = (o) => buildBook({ accounts: [typed], positions: [], trades: [], options: [], prices, marks: null, perf: {}, today, sessionClosed: false, lastClosedSessionET: '2026-12-29', ...o })

describe('My positions columns', () => {
  const rows = [shareRow(pos(), { prices, today }), shareRow(pos({ id: 'p2', shares: 30, entryPrice: 104, stopPrice: 95 }), { prices, today })]
  it('a stock held twice is one line: shares added, average weighted, a stop only when they agree', () => {
    expect([combined('qty', rows), combined('avg', rows), combined('pnl', rows), combined('stop', rows), combined('side', rows)]).toEqual([40, 103, 280, null, 'Long'])
    expect(combined('pct', rows)).toBeCloseTo(280 / 4120 * 100, 6)
  })
  it('dollars follow the hide choice and stay out of a picture', () => {
    const open = positionColumns(rows, writer(), true), hid = positionColumns(rows, writer({ hideUsd: true }), true)
    expect([open.pf_pnl.cells.AAA.t, open.pf_pnl.shareHidden, open.pf_avg.shareHidden]).toEqual(['+$280.00', false, false])
    expect([hid.pf_pnl.cells.AAA.t, hid.pf_qty.cells.AAA.t, hid.pf_pnl.shareHidden]).toEqual(['•••••', '••••', true])
    expect(positionColumns(rows, writer()).pf_value.shareHidden).toBe(true)
    expect(shownCols({ cols: DEFAULT_COLUMNS }, { hideUsd: true, hidePct: false })).toEqual(['side', 'pct', 'avg', 'last'])
  })
})

describe('a row', () => {
  it('a long: P&L, today, stop, R and risk', () => {
    const r = shareRow(pos(), { prices, today })
    expect(r).toMatchObject({ value: 1100, pnl: 100, pct: 10, day: 20, r: 1, risk: 200, stop: 90 })
    expect(r.sdist).toBeCloseTo(18.18, 2)
  })
  it('a short earns as the price falls', () => {
    const r = shareRow(pos({ side: 'Short', entryPrice: 120, stopPrice: 130 }), { prices, today })
    expect(r).toMatchObject({ pnl: 100, day: -20, r: 1, risk: 200 })
  })
  it('opened today: the day runs from the entry; a broker’s placeholder stop is no stop', () => {
    expect(shareRow(pos({ entryDate: today, entryPrice: 109 }), { prices, today }).day).toBe(10)
    expect(shareRow(pos({ source: 'broker', stopPrice: 100 }), { prices, today })).toMatchObject({ stop: null, r: null, risk: null })
  })
  it('past its stop: not nothing at risk, but past it; a stop in profit locks that in', () => {
    expect(shareRow(pos({ entryPrice: 130, stopPrice: 120 }), { prices, today })).toMatchObject({ risk: null, past: 100, locked: null })
    expect(shareRow(pos({ raiseToBreakeven: true, breakevenStop: 105 }), { prices, today })).toMatchObject({ risk: 50, past: null, locked: 50 })
    expect(shareRow(pos({ side: 'Short', entryPrice: 130, stopPrice: 140, raiseToBreakeven: true, breakevenStop: 120 }), { prices, today })).toMatchObject({ risk: 100, locked: 100 })
  })
  it('a broker’s position raised to breakeven: its stop is the entry, nothing is locked in, and it has no R', () => {
    expect(shareRow(pos({ source: 'broker', stopPrice: 100, raiseToBreakeven: true, breakevenStop: 100 }), { prices, today })).toMatchObject({ stop: 100, risk: 100, locked: null, r: null })
    expect(shareRow(pos({ source: 'broker', stopPrice: 100, raiseToBreakeven: true, breakevenStop: 105 }), { prices, today })).toMatchObject({ stop: 105, locked: 50, r: null })
  })
  it('more shares: the new average, and a first stop left in profit becomes the stop now', () => {
    expect(addedTo(pos(), '10', '120')).toEqual({ shares: 20, entryPrice: 110 })
    expect(addedTo(pos(), '', '120')).toBe(null)
    expect(addPatch(pos(), { shares: 20, entryPrice: 110 })).toEqual({ shares: 20, entryPrice: 110 })
    expect(addPatch(pos(), { shares: 40, entryPrice: 85 })).toEqual({ shares: 40, entryPrice: 85, stopPrice: 0, raiseToBreakeven: true, breakevenStop: 90 })
  })
  it('no price: no figure, never a zero', () => {
    expect(shareRow(pos({ symbol: 'ZZZ' }), { prices, today })).toMatchObject({ px: null, pnl: null, day: null, value: null })
  })
})

describe('an account typed in', () => {
  it('start, plus what closed after fees, plus what is open; the day it closed carries it', () => {
    const b = book({ positions: [pos()], trades: [trade()] })
    expect(b.value).toBe(10000 + 98 + 100)
    expect(b.days.get('2026-12-15')).toBe(98)
    expect(b.today).toBe(20)
    expect(periodOf(b, 'month', today).v).toBe(118)
    expect(b.curve.at(-1).value).toBe(b.value)
  })
  it('a trade closed today counts once, from yesterday’s close', () => {
    const b = book({ trades: [trade({ exitDate: today })] })
    expect(b.today).toBe(20)                      // 10 × (60 − 58)
    expect(b.closedToday).toHaveLength(1)
    expect(b.value).toBe(10098)
    expect(closedTodayMove({ kind: 'share', pnl: 98, entry: today, sym: 'BBB' }, prices, today)).toBe(98)
  })
  it('sold before its first trade of the day it counts from the last close, not from the one before', () => {
    const row = { price: 61, day_close: 61, prev_close: 58, change_pct: 5.17, market_closed: true, session_close_at: Date.UTC(2026, 11, 29, 21) / 1000 }
    const sold = (exitPrice, day = today) => book({ trades: [trade({ exitDate: day, exitPrice })], prices: { BBB: row }, today: day }).today
    expect([sold(61), sold(61.5)]).toEqual([0, 5])
    expect(sold(61, '2026-12-29')).toBe(30)        // on the day before it was that day's move
  })
  it('where nobody knows the close before it counts nothing, never all the trade ever made', () => {
    const unknown = { price: 61, day_close: 61, prev_close: 0, change_pct: 0, market_closed: true, session_close_at: null }
    for (const prices of [{ BBB: unknown }, {}]) expect(book({ trades: [trade({ exitDate: today })], prices }).today).toBe(0)
    expect(book({ trades: [trade({ exitDate: today })], prices: { BBB: { price: 61, prev_close: 0, change_pct: 22 } } }).today).toBeCloseTo(10 * (60 - 50), 6)
  })
})

describe('a broker account', () => {
  const perf = { equitySeries: [{ date: '2026-12-23', value: 19000 }, { date: '2026-12-28', value: 21100 }, { date: '2026-12-29', value: 21000 }, { date: '2026-12-30', value: 99 }], flows: [{ date: '2026-12-26', amount: 2000 }] }
  it('its days are the steps of its value without the money put in; today is live', () => {
    const { days, since } = brokerDays(perf, today)
    expect([...days]).toEqual([['2026-12-28', 100], ['2026-12-29', -100]])
    expect(since).toBe('2026-12-23')
  })
  it('at night its rows have the broker’s own prices once they are those of that session; an account read before its rows came has the prices of now', () => {
    const read = { ...broker, brokerBalanceSyncedAt: '2026-12-30T22:10:00Z' }      // 17:10 in New York
    const px = (session) => book({ accounts: [read], positions: [pos({ accountId: 'b', source: 'broker', brokerPrice: 109, brokerPriceSession: session })], sessionClosed: true, lastClosedSessionET: today }).rows[0].px
    expect([px(today), px('2026-12-29')]).toEqual([109, 110])
  })
  it('without a price for anything that is open nobody knows what today did, and it is not called $0.00', () => {
    const held = pos({ accountId: 'b', source: 'broker' }), none = (o) => book({ prices: {}, ...o })
    const b = none({ accounts: [broker], positions: [held] })
    expect([b.today, periodOf(b, 'day', today).v, periodOf(b, 'day', today).pct]).toEqual([null, null, null])
    expect(none({ positions: [pos()] }).today).toBe(null)
    expect(none({ accounts: [typed, broker], positions: [held] }).today).toBe(0)                                   // in the other one nothing is open
    expect(none({}).today).toBe(0)
    expect(book({ positions: [pos({ symbol: 'ZZZ' })], trades: [trade({ exitDate: today })] }).today).toBe(20)      // and what was sold is known
  })
  it('the tiles are the sum of the calendar, and say when the history starts late', () => {
    const b = book({ accounts: [typed, broker], positions: [pos({ accountId: 'b', source: 'broker' })], perf: { b: perf } })
    expect(b.value).toBe(10000 + 18000 + 1100)
    expect(b.today).toBe(20)
    expect(periodOf(b, 'week', today)).toMatchObject({ v: 20, since: null })
    expect(periodOf(b, 'year', today)).toMatchObject({ v: 20, since: '2026-12-23' })
    const shown = monthWeeks(b.days, '2026-12', today).reduce((s, w) => s + (w.v || 0), 0)
    expect(shown).toBe(periodOf(b, 'month', today).v)
  })
})

describe('a holiday, and a weekend', () => {
  const broke = { ...broker, brokerTotalEquity: 19100, brokerCash: 18000 }
  it('a value read on Christmas Day belongs to the 24th', () => {
    const series = [['2026-12-23', 100], ['2026-12-24', 110], ['2026-12-25', 111], ['2026-12-28', 120]].map(([date, value]) => ({ date, value }))
    expect([...brokerDays({ equitySeries: series }, '2026-12-29').days]).toEqual([['2026-12-24', 11], ['2026-12-28', 9]])
  })
  it('on New Year’s Day the last session is in the week once, whichever of the two days asks', () => {
    const perf = { b: { equitySeries: [{ date: '2026-12-29', value: 19000 }, { date: '2026-12-30', value: 19080 }, { date: '2026-12-31', value: 19100 }], flows: [] } }
    const b = book({ accounts: [broke], positions: [pos({ accountId: 'b', source: 'broker' })], perf, today: '2026-12-31' })
    expect(b.today).toBe(20)
    expect(periodOf(b, 'week', '2026-12-31').v).toBe(100)
    expect(periodOf(b, 'week', '2027-01-01').v).toBe(100)
    expect(monthWeeks(b.days, '2026-12', '2027-01-01').at(-1).v).toBe(100)
  })
  it('what was sold on Friday stays in Friday’s day at the weekend', () => {
    const sold = trade({ accountId: 'b', entryDate: '2026-12-01', exitDate: '2026-12-18T19:00:00Z' })
    const at = (today) => book({ accounts: [broke], trades: [sold], today })
    expect(at('2026-12-18')).toMatchObject({ today: 20, closedToday: [{ sym: 'BBB' }] })
    expect(at('2026-12-19').today).toBe(0)        // why the widget gives the session and not the calendar day (usePortfolio.js)
  })
  it('a trade typed in with Saturday’s date counts to Friday, once', () => {
    const b = book({ trades: [trade({ exitDate: '2026-12-19', pnlDollar: 100, pnlDollarNet: 98 })], today: '2026-12-18' })
    expect(b.closedToday.map((t) => t.sym)).toEqual(['BBB'])
    expect([b.today, periodOf(b, 'day', '2026-12-18').v, periodOf(b, 'week', '2026-12-18').v]).toEqual([20, 20, 20])
  })
})

describe('a coin that was sold', () => {
  afterEach(() => { vi.useRealTimers() })
  const only = (b) => [...b.days].filter(([, v]) => v)
  const coin = (o) => trade({ symbol: 'BTCUSD', shares: 1, entryPrice: 900, exitPrice: 1000, entryDate: '2026-12-10', exitDate: '2026-12-18', pnlDollar: 100, pnlDollarNet: 100, ...o })
  /** [today, the cell of that Friday, how many were closed], with the coin's row as it is at that moment. */
  const at = (utc, prev_close, o) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(utc))
    const b = book({ trades: [coin(o)], prices: { BTCUSD: { price: 1100, prev_close, asset_class: 'crypto' } }, today: '2026-12-18' })
    return [b.today, b.days.get('2026-12-18'), b.closedToday.length]
  }
  it('on its own day it counts from the close before; when the coin’s next day has begun it is no part of today, and its day has what it made', () => {
    expect(at('2026-12-18T20:00:00Z', 950)).toEqual([50, 50, 1])
    expect(at('2026-12-19T01:00:00Z', 1010)).toEqual([0, 100, 1])       // Friday, 20:00 in New York, and midnight past in London
    expect(at('2026-12-19T17:00:00Z', 1010)).toEqual([0, 100, 1])
    expect(at('2026-12-20T17:00:00Z', 1200)).toEqual([0, 100, 1])
  })
  it('sold in the evening after that midnight it counts from it', () => {
    expect(at('2026-12-19T02:00:00Z', 1010, { exitDate: '2026-12-19T01:00:00+00:00' })).toEqual([-10, -10, 1])
  })
  it('sold during the day and typed in that evening, or a day later, it belongs to the day that was typed', () => {
    expect(at('2026-12-19T02:00:00Z', 1010, { createdAt: '2026-12-19T01:00:00+00:00' })).toEqual([0, 100, 1])
    expect(at('2026-12-19T17:00:00Z', 1010, { exitDate: '2026-12-18', createdAt: '2026-12-19T15:00:00+00:00' })).toEqual([0, 100, 1])
  })
  it('bought and sold within one of its days it counts whole', () => {
    expect(at('2026-12-19T17:00:00Z', 960, { entryDate: '2026-12-19T01:30:00+00:00', exitDate: '2026-12-19T16:00:00+00:00' })).toEqual([100, 100, 1])
  })
  it.each(['BTCUSD', 'AAA'])('%s dated January 2 belongs to the new year, and dated on a Monday holiday to that week', (symbol) => {
    const later = (exitDate, day) => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(`${day}T17:00:00Z`)); return book({ trades: [coin({ symbol, exitDate })], today: day }) }
    const january = later('2027-01-02', '2027-01-15')
    expect(only(january)).toEqual([['2027-01-01', 100]])
    expect(['year', 'month'].map((k) => periodOf(january, k, '2027-01-15').v)).toEqual([100, 100])
    expect(monthWeeks(january.days, '2027-01', '2027-01-15')[0].v).toBe(100)
    expect(periodOf(later('2027-01-18', '2027-01-19'), 'week', '2027-01-19').v).toBe(100)
    expect(only(later('2027-01-10', '2027-01-15'))).toEqual([['2027-01-08', 100]])       // a Sunday: Friday's cell
  })
  it('bought on Friday and sold on Saturday, Saturday has only its own part', () => {
    expect(at('2026-12-19T17:00:00Z', 960, { entryDate: '2026-12-18', exitDate: '2026-12-19' })).toEqual([40, 40, 1])
  })
})

it('a stock without a trade yet: nothing today, in dollars and in percent', () => {
  const row = { price: 102, day_close: 102, prev_close: 95, change_pct: 7.37, market_closed: true, session_close_at: Date.UTC(2026, 11, 18, 21) / 1000 }
  expect(shareRow(pos(), { prices: { AAA: row }, today: '2026-12-21' })).toMatchObject({ day: 0, chg: 0 })
  expect(shareRow(pos(), { prices: { AAA: row }, today: '2026-12-18' })).toMatchObject({ day: 70, chg: 7.37 })
})

describe('an option', () => {
  const call = (o) => ({ id: 's1', accountId: 'b', underlying: 'CCC', strategyType: 'long_call', status: 'open', source: 'broker', entryDate: '2026-12-28', netEntry: 300, fees: 0,
    legs: [{ legIndex: 0, side: 'buy', contractType: 'call', strike: 50, expiration: '2027-02-19', qty: 1, entryPrice: 3 }], ...o })
  const opened = (o) => { const b = book({ accounts: [broker], options: [call(o), call({ id: 's2', status: 'closed', closedAt: '2026-12-29T18:00:00Z', pnlDollar: 40, ...o })] }); return [b.rows[0].opened, b.done[0].opened] }
  it('held for days and sold, it adds nothing to a linked account’s day: the days before have what it made', () => {
    const day = (account, o, on = '2026-12-31') => { const b = book({ accounts: [account], options: [call({ accountId: account.id, status: 'closed', closedAt: `${on}T15:00:00Z`, pnlDollar: 5000, ...o })], today: on }); return [b.today, b.closedToday.length] }
    expect(day(broker, { entryDate: '2026-12-21' })).toEqual([0, 1])
    expect(day(broker, { entryDate: '2026-12-29' })).toEqual([0, 1])
    expect(day(broker, { entryDate: '2026-12-30' })).toEqual([5000, 1])                           // one night
    expect(day(broker, { entryDate: '2026-12-31' }, '2027-01-04')).toEqual([5000, 1])             // one night too: over New Year and the weekend
    expect(day(broker, { entryDate: '2026-12-30' }, '2027-01-04')).toEqual([0, 1])
    expect(day(broker, { entryDate: '2026-12-31', entryEstimated: true })).toEqual([0, 1])       // nobody knows since when
    expect(day(broker, { entryDate: '2026-12-31' })).toEqual([5000, 1])
    expect(day(typed, { entryDate: '2026-12-21' })).toEqual([5000, 1])                            // typed in: its days before have nothing of it
  })
  it('exercised or assigned in a linked account, the day is what the account made, whatever its shares met there', () => {
    // As the server books it (api/services/journal_two/fifo.py): the oldest shares go first, and what is left of a stock is one row with its
    // average price and the day of its first purchase. `n`: bought above 0, sold below.
    const long = '2026-11-10T16:00:00+00:00', mean = (l) => l.reduce((a, x) => a + x.n * x.at, 0) / l.reduce((a, x) => a + x.n, 0)
    const booked = (fills) => {
      const lots = [], trades = []
      for (const f of fills) {
        let left = f.n; const way = Math.sign(f.n), took = []
        while (left && lots.length && Math.sign(lots[0].n) !== way) {
          const n = Math.min(Math.abs(lots[0].n), Math.abs(left)); took.push({ ...lots[0], n: -way * n }); lots[0].n += way * n; left -= way * n
          if (!lots[0].n) lots.shift()
        }
        if (took.length) trades.push(trade({ id: `t${trades.length}`, accountId: 'b', symbol: 'CCC', side: way < 0 ? 'Long' : 'Short', shares: Math.abs(took.reduce((a, x) => a + x.n, 0)), entryPrice: mean(took), entryDate: took[0].when, exitPrice: f.at, exitDate: f.when, pnlDollar: null, pnlDollarNet: null }))
        if (left) lots.push({ ...f, n: left })
      }
      for (const t of trades) t.pnlDollar = t.pnlDollarNet = (t.side === 'Long' ? 1 : -1) * t.shares * (t.exitPrice - t.entryPrice)
      const n = lots.reduce((a, x) => a + x.n, 0)
      return { trades, positions: n ? [pos({ accountId: 'b', source: 'broker', symbol: 'CCC', side: n > 0 ? 'Long' : 'Short', shares: Math.abs(n), entryPrice: mean(lots), entryDate: lots[0].when, entryEstimated: false })] : [] }
    }
    const wrong = [], friday = [[60, 61]], monday = [[61, 58], [61, 75]]; let seen = 0      // Friday's exercise can be dated Monday, when the stock stands beyond the strike no more
    for (const [S, prices, legs] of [
      ['2026-12-31', friday, [['call', 'buy', 50], ['call', 'buy', 60.5], ['put', 'sell', 70], ['put', 'sell', 61.5], ['put', 'buy', 70], ['put', 'buy', 61.5], ['call', 'sell', 50], ['call', 'sell', 60.5]]],
      ['2027-01-04', monday, [['call', 'buy', 60], ['put', 'sell', 70], ['put', 'buy', 70], ['call', 'sell', 60]]],
    ])
      for (const [was, now] of prices) for (const [type, side, strike] of legs) for (const held of [0, 50, 100, 300, -100, -50]) for (const qty of [1, 2]) for (const since of ['weeks', 'the day before', 'that day']) for (const records of ['whole', 'without its fill', 'without the shares held', 'and its shares sold at once', 'and its shares sold with 50 bought that day']) {
        const night = `${S}T00:00:00Z`, dir = side === 'buy' ? 1 : -1, up = type === 'call' ? 1 : -1, came = dir * up * qty * 100, more = records.endsWith('that day') ? 50 : 0, again = more || records.endsWith('at once')
        if ((again && came < 0) || (more && held > 0) || (records === 'without the shares held' && !held)) continue      // older ones gone in the same order: only the server's lots know which are left
        const worth = since === 'that day' ? 0 : dir * qty * 100 * Math.max(0, up * (was - strike)), paid = dir * qty * 380
        const fills = [{ n: held, at: 40, when: long }, { n: came, at: strike, when: night }, { n: more, at: 60.8, when: `${S}T15:00:00Z` }, ...(again ? [{ n: -came - more, at: 60.5, when: `${S}T19:00:00Z` }] : [])].filter((f) => f.n)
        const b = booked(fills), total = fills.reduce((a, f) => a + f.n, 0), flow = fills.slice(held ? 1 : 0).reduce((a, f) => a - f.n * f.at, 0)
        const estimate = { entryEstimated: true, entryDate: '2027-01-01T05:30:00Z' }
        if (records === 'without its fill') b.positions = b.positions.map((p) => ({ ...p, ...estimate }))
        if (records === 'without the shares held') { b.trades = []; if (!total || Math.sign(total) === Math.sign(held)) b.positions = b.positions.map((p) => ({ ...p, ...estimate })) }
        if (side === 'buy' && up * (now - strike) <= 0 && !b.trades.length && !b.positions.length) continue      // nobody can tell it from one sold for $0.00
        const option = call({ strategyType: `${side === 'buy' ? 'long' : 'short'}_${type}`, status: side === 'buy' ? 'closed' : 'assigned', closedAt: night, netExit: 0, netEntry: paid, pnlDollar: -paid,
          entryDate: { weeks: '2026-12-01T16:00:00+00:00', 'the day before': `${S > '2027' ? '2026-12-31' : '2026-12-30'}T16:00:00+00:00`, 'that day': `${S}T15:00:00+00:00` }[since],
          legs: [{ legIndex: 0, side, contractType: type, strike, expiration: S, qty, entryPrice: 3.8, exitPrice: 0 }] })
        const made = total * now + flow - (since === 'that day' ? paid : 0) - held * was - worth
        const { today: said } = book({ accounts: [broker], today: S, prices: { CCC: { price: now, prev_close: was } }, options: [option], ...b })
        seen++; if (Math.abs(said - made) > 0.01) wrong.push(`${was} to ${now}: ${side} ${type} ${strike}, ${held} held, ${qty} contracts, opened ${since}, records ${records}: ${said} and not ${made}`)
      }
    expect([seen, wrong]).toEqual([2058, []])
  })
  it('sold for $0.00 in a linked account it brought no shares: what it was worth, or what one night cost', () => {
    const day = (entryDate, strike, close) => book({ accounts: [broker], today: '2026-12-31', prices: { CCC: { price: 61, prev_close: close } }, options: [call({ status: 'closed', entryDate, closedAt: '2026-12-31T15:00:00Z', netExit: 0, pnlDollar: -300, legs: [{ legIndex: 0, side: 'buy', contractType: 'call', strike, expiration: '2026-12-31', qty: 1, entryPrice: 3 }] })] }).today
    expect([day('2026-12-10', 65, 60), day('2026-12-10', 62, 63), day('2026-12-30', 65, 60), day('2026-12-31', 65, 60)]).toEqual([0, -100, -300, -300])
    // 50 shares of it bought that day at $60.80 are not its own
    const beside = (strike, type, side) => book({ accounts: [broker], today: '2026-12-31', prices: { CCC: { price: 61, prev_close: 60 } }, positions: [pos({ accountId: 'b', source: 'broker', symbol: 'CCC', shares: 50, entryPrice: 60.8, entryDate: '2026-12-31T15:30:00Z' })], options: [call({ status: 'closed', entryDate: '2026-12-10', closedAt: '2026-12-31T15:00:00Z', netExit: 0, pnlDollar: -300, legs: [{ legIndex: 0, side, contractType: type, strike, expiration: '2026-12-31', qty: 1, entryPrice: 3, exitPrice: 0 }] })] }).today
    expect([beside(65, 'call', 'buy'), beside(55, 'put', 'sell')].map((v) => Math.round(v * 100) / 100)).toEqual([10, 10])
  })
  it('exercised or assigned in a linked account, it takes back what it was worth at the close before, and its shares bring the rest', () => {
    // the stock closed at $60 and stands at $61
    const day = (o, leg, shares) => book({
      accounts: [broker], today: '2026-12-31', prices: { CCC: { price: 61, prev_close: 60 } },
      options: [call({ status: 'closed', entryDate: '2026-12-10', closedAt: '2026-12-31T21:00:00Z', netExit: 0, pnlDollar: -300, legs: [{ legIndex: 0, side: 'buy', contractType: 'call', strike: 50, expiration: '2026-12-31', qty: 1, entryPrice: 3, ...leg }], ...o })],
      ...shares,
    }).today
    const bought = (side, at) => ({ positions: [pos({ accountId: 'b', source: 'broker', symbol: 'CCC', side, shares: 100, entryPrice: at, entryDate: '2026-12-31T21:00:00Z' })] })
    expect(day({}, {}, bought('Long', 50))).toBeCloseTo(100, 6)                                                                                   // a call at $50: −$1,000 and +$1,100
    expect(day({ strategyType: 'long_put' }, { contractType: 'put', strike: 70 }, bought('Short', 70))).toBeCloseTo(-100, 6)                       // a put at $70: −$1,000 and +$900
    expect(day({ strategyType: 'short_put', netEntry: -300 }, { side: 'sell', contractType: 'put', strike: 70 }, bought('Long', 70))).toBeCloseTo(100, 6)   // sold to another, who used it
    expect(day({ status: 'expired' }, { strike: 65 })).toBe(0)                                                                                    // ran out worth nothing
    expect(day({ netExit: 1200, pnlDollar: 900 }, {})).toBe(0)                                                                                    // sold: see above
  })
  it('was opened on its day; of one only seen in the broker’s list nobody knows since when it was held', () => {
    expect(opened({ entryEstimated: false })).toEqual(['2026-12-28', '2026-12-28'])
    expect(opened({ entryEstimated: true })).toEqual([null, null])
  })
})

describe('the calendar', () => {
  it('a weekend and a holiday count as the last session before them; days with nothing known stay empty', () => {
    expect(['2026-12-20', '2026-12-25', '2026-12-27', '2026-12-28', '2027-01-01', '2027-01-18'].map(sessionOf))
      .toEqual(['2026-12-18', '2026-12-24', '2026-12-24', '2026-12-28', '2026-12-31', '2027-01-15'])
    const w = monthWeeks(new Map([['2026-12-15', 98]]), '2026-12', today)
    expect(w).toHaveLength(5)
    expect(w[0].cells[0]).toMatchObject({ day: '2026-11-30', inMonth: false, v: null })
    expect(w[2]).toMatchObject({ v: 98 })
    expect(w[0].v).toBeNull()
  })
})

describe('the table', () => {
  const rows = [{ name: 'A', pct: null, side: 'Long' }, { name: 'B', pct: 2, side: 'Short', pnl: 2, cost: 100 }, { name: 'C', pct: 5, side: 'Long', pnl: 10, cost: 100 }]
  it('empty cells stay last both ways', () => {
    expect(sortRows(rows, { key: 'pct', dir: 'desc' }).map((r) => r.name)).toEqual(['C', 'B', 'A'])
    expect(sortRows(rows, { key: 'pct', dir: 'asc' }).map((r) => r.name)).toEqual(['B', 'C', 'A'])
  })
  it('groups, and a total percent weighed by cost', () => {
    expect(groupRows(rows, 'side').map((g) => [g.name, g.rows.length])).toEqual([['Long', 2], ['Short', 1]])
    expect(totalOf('pct', rows)).toBe(6)
    expect(totalOf('avg', rows)).toBeNull()
  })
  it('heads-up badges', () => {
    const r = { kind: 'share', sym: 'A', stop: 9, sdist: 1.2, weight: 25 }
    expect(flagsOf(r, 3).map((f) => f.label)).toEqual(['Earnings 3d', 'Near stop', 'Large'])
    expect(flagsOf({ ...r, sdist: -1, weight: 5 }).map((f) => f.label)).toEqual(['Past stop'])
    expect(flagsOf(r, null, { hidePct: true }).at(-1).words).toBe('A is a large part of your account')
    expect(flagsOf({ kind: 'option', sym: 'A', stop: null, weight: 1 })).toEqual([])
  })
})

describe('the saved choices', () => {
  it('opens on Overview with the default columns', () => {
    expect(viewOf(null)).toMatchObject({ tab: 'overview', cols: DEFAULT_COLUMNS, sort: { key: 'pct', dir: 'desc' }, accounts: null, hideUsd: false, hidePct: false, shareUsd: false })
  })
  it('puts right what is no longer known', () => {
    expect(viewOf({ tab: 'overview', tabsOff: ['overview'], cols: ['side', 'gone'], sort: { key: 'gone' } })).toMatchObject({ tab: 'positions', cols: ['side'], sort: { key: 'sym', dir: 'asc' } })
  })
  it('the untouched Default account adds nothing; used, or alone, it counts', () => {
    const spare = { id: 'd', name: 'Default', balanceSource: 'manual', startingBalance: 100000, accountSizeIsDefault: true }
    expect(realAccounts([broker, spare], [])).toEqual([broker])
    expect(realAccounts([broker, spare], [{ accountId: 'd' }])).toEqual([broker, spare])
    expect(realAccounts([spare], [])).toEqual([spare])
  })
  it('an account that was deleted does not empty the widget', () => {
    expect(pickedAccounts([typed, broker], ['b'])).toEqual([broker])
    expect(pickedAccounts([typed], ['gone'])).toEqual([typed])
  })
})
