// Throw-away: one proof a finding. Each prints what every place shows (new, before the newest commit, before the change).
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { __resetForTest, getSnapshot, pollNow, registerTickers } from '../../../hooks/livePriceStore'
import { mergeLiveQuote } from '../../../lib/liveQuoteMerge'
import { CODE, NY, dayFor, load, r2 } from './kit.js'

beforeEach(() => { __resetForTest() })
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })
const account = { id: 'b', name: 'B', balanceSource: 'broker', brokerTotalEquity: 50000, brokerCash: 40000, brokerBalanceSyncedAt: null }
const hand = { id: 'b', name: 'B', balanceSource: 'manual', startingBalance: 50000, accountSize: 50000 }
const tick = () => new Promise((r) => setTimeout(r, 0))
const pos = (o) => ({ id: o.symbol, side: 'Long', shares: 10, entryPrice: 20, entryDate: '2026-12-01T15:00:00+00:00', source: 'broker', accountId: 'b', ...o })
const say = (code, stamp, positions, prices, acc = account) => {
  const C = CODE[code], iso = dayFor(code, stamp)
  const live = C.calc.brokerLiveSummary(acc, positions, [], prices, iso, null, false)
  const h = C.head({ account: acc, live, positions, prices, todayIso: iso, preferBrokerMarks: false })
  const rows = C.rows(positions, prices, iso, false)
  const book = C.book({ accounts: [acc], positions, trades: [], options: [], prices, marks: null, perf: {}, today: iso, sessionClosed: false, lastClosedSessionET: null })
  return { line: h && `${h.word} ${r2(h.today)}${h.after ? `, after hours ${r2(h.after.dollar)}` : ''}`, rows: rows.map((r) => `${r.symbol} ${r2(r.todayDollar)} (${r2(r.changePct)}%)`).join(', '), sum: r2(rows.reduce((a, r) => a + (r.todayDollar || 0), 0)), widget: r2(book.today) }
}

describe('a page left open since the evening', () => {
  const walk = async (order, stops) => {
    const { sets } = load('live')
    const moments = sets.zero_maps
    let rows = {}
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, headers: new Headers(), json: async () => JSON.parse(JSON.stringify(rows)) })))
    const out = []
    let off = null
    for (const [stamp, without = []] of stops) {
      const [day, hm] = stamp.split('T')
      vi.setSystemTime(NY(day, hm))
      rows = Object.fromEntries(Object.entries(moments[stamp].rows).filter(([s]) => order.includes(s) && !without.includes(s)))
      if (!off) off = registerTickers(order)
      pollNow(); await tick(); await tick(); pollNow(); await tick(); await tick()
      const merged = (from) => Object.fromEntries(order.map((s) => [s, mergeLiveQuote(from[s], undefined)]).filter(([, r]) => r))
      const positions = order.map((symbol) => pos({ symbol }))
      out.push({ stamp, open: say('new', stamp, positions, merged(getSnapshot())), fresh: say('new', stamp, positions, merged(rows)), before: say('old', stamp, positions, merged(getSnapshot())), kept: getSnapshot()[order[0]] })
    }
    off()
    return out
  }
  it('pre-market: the first stock of the list has not traded yet', async () => {
    const [, a] = await walk(['THIN', 'LIVE'], [['2027-01-04T18:00'], ['2027-01-05T08:00']])
    console.log('THIN first\n open  ', JSON.stringify(a.open), '\n fresh ', JSON.stringify(a.fresh), '\n before', JSON.stringify(a.before), '\n kept row', JSON.stringify(a.kept))
    const [, b] = await walk(['EVE', 'LIVE'], [['2027-01-04T18:00'], ['2027-01-05T08:00']])
    console.log('EVE first\n open  ', JSON.stringify(b.open), '\n fresh ', JSON.stringify(b.fresh), '\n before', JSON.stringify(b.before))
    const [, c] = await walk(['LIVE', 'THIN'], [['2027-01-04T18:00'], ['2027-01-05T08:00']])
    console.log('LIVE first\n open  ', JSON.stringify(c.open), '\n fresh ', JSON.stringify(c.fresh))
    expect(a.open.line).toBe('today 0, after hours 0')
    expect(a.fresh.line).toMatch(/^overnight/)
    expect(c.open.line).toBe(c.fresh.line)
  })
  it('after the opening: a stock with an evening trade that has not traded yet today', async () => {
    const [, , a] = await walk(['LIVE', 'EVE'], [['2027-01-04T18:00'], ['2027-01-05T08:00'], ['2027-01-05T09:50', ['EVE']]])
    console.log('9:50\n open  ', JSON.stringify(a.open), '\n fresh ', JSON.stringify(a.fresh), '\n before', JSON.stringify(a.before))
    expect(a.open.line).toMatch(/after hours/)
    expect(a.fresh.line).not.toMatch(/after hours/)
  })
})

describe('bought between 19:00 and 20:00 New York in winter', () => {
  it('the evening before the session shown', () => {
    const { story, sets } = load('live')
    vi.useFakeTimers({ toFake: ['Date'] })
    // bought Wednesday Dec 30 at 19:30 for 98. Closes: Dec 30 95, Dec 31 102.
    expect([story.closes.LIVE['2026-12-30'], story.closes.LIVE['2026-12-31']]).toEqual([95, 102])
    const late = [pos({ symbol: 'LIVE', entryPrice: 98, entryDate: '2026-12-31T00:30:00+00:00' })], early = [pos({ symbol: 'LIVE', entryPrice: 98, entryDate: '2026-12-30T23:30:00+00:00' })]
    for (const stamp of ['2026-12-30T19:59', '2026-12-31T12:00', '2026-12-31T20:01', '2027-01-01T12:00', '2027-01-02T12:00', '2027-01-04T03:59']) {
      vi.setSystemTime(NY(...stamp.split('T')))
      const prices = sets.zero_maps[stamp].rows
      console.log(stamp, 'bought 19:30:', JSON.stringify(say('new', stamp, late, prices).line), 'rows', say('new', stamp, late, prices).sum, '| before the change', say('old', stamp, late, prices).line, '| bought 18:30:', say('new', stamp, early, prices).line)
    }
    vi.setSystemTime(NY('2027-01-02', '12:00'))
    expect(say('new', '2027-01-02T12:00', late, sets.zero_maps['2027-01-02T12:00'].rows).sum).toBe(40)
    expect(say('old', '2027-01-02T12:00', late, sets.zero_maps['2027-01-02T12:00'].rows).sum).toBe(70)
  })
  it('sold again in that session it counts from the close', () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NY('2026-12-31', '15:00'))
    const C = CODE.new, prices = { LIVE: { price: 102, prev_close: 95, change_pct: 7.37, day_close: 102 } }
    const at = { accounts: [hand], options: [], prices, marks: null, perf: {}, today: dayFor('new', '2026-12-31T15:00'), sessionClosed: false, lastClosedSessionET: null }
    const held = C.book({ ...at, positions: [pos({ symbol: 'LIVE', entryPrice: 98, entryDate: '2026-12-31T00:30:00+00:00', source: 'manual' })], trades: [] }).today
    const sold = C.book({ ...at, positions: [], trades: [{ id: 't', accountId: 'b', symbol: 'LIVE', side: 'Long', shares: 10, entryPrice: 98, exitPrice: 102, entryDate: '2026-12-31T00:30:00+00:00', exitDate: '2026-12-31T20:00:00+00:00', pnlDollar: 40, pnlDollarNet: 40 }] }).today
    console.log('widget Today, still held', held, '| just sold at the same price', sold)
    expect([held, sold]).toEqual([40, 70])
  })
})

describe('a coin held for weeks and sold', () => {
  it('Today in the Portfolio widget', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    // half a coin, bought Nov 10 for 60,000, sold Friday Dec 18 at noon for 90,000. Its closes at 0:00 UTC: Dec 18 89,000, Dec 19 90,500, Dec 20 91,000, Dec 21 90,800.
    const prev = { '2026-12-18': 89000, '2026-12-19': 90500, '2026-12-20': 91000, '2026-12-21': 90800 }
    const trade = { id: 't', accountId: 'b', symbol: 'BTCUSD', side: 'Long', shares: 0.5, entryPrice: 60000, exitPrice: 90000, entryDate: '2026-11-10T17:00:00+00:00', exitDate: '2026-12-18T17:00:00+00:00', pnlDollar: 15000, pnlDollarNet: 15000 }
    const seen = []
    for (const stamp of ['2026-12-18T12:30', '2026-12-18T18:59', '2026-12-18T19:01', '2026-12-19T12:00', '2026-12-20T12:00', '2026-12-21T03:59', '2026-12-21T04:01']) {
      vi.setSystemTime(NY(...stamp.split('T')))
      const prices = { BTCUSD: { price: 91200, prev_close: prev[new Date().toISOString().slice(0, 10)], change_pct: 1, asset_class: 'crypto', market_session: 'regular' } }
      const of = (code) => r2(CODE[code].book({ accounts: [hand], positions: [], trades: [trade], options: [], prices, marks: null, perf: {}, today: dayFor(code, stamp), sessionClosed: false, lastClosedSessionET: null }).today)
      seen.push([stamp, of('new'), of('mid'), of('old')])
    }
    console.log(seen.map(([s, a, b, c]) => `${s}  now ${a} | before the newest commit ${b} | before the change ${c}`).join('\n'))
    expect(seen.find(([s]) => s === '2026-12-20T12:00')).toEqual(['2026-12-20T12:00', 15000, -500, 0])
  })
})

describe('a stock sold before its row has turned', () => {
  it('Today in the Portfolio widget, at 8:00', () => {
    const { sets } = load('live')
    vi.useFakeTimers({ toFake: ['Date'] })
    const out = []
    for (const stamp of ['2027-01-04T08:00', '2027-01-04T09:31']) {
      vi.setSystemTime(NY(...stamp.split('T')))
      const row = sets.zero_maps[stamp].rows.THIN
      const trade = { id: 't', accountId: 'b', symbol: 'THIN', side: 'Long', shares: 10, entryPrice: 20, exitPrice: 51.5, entryDate: '2026-12-01T17:00:00+00:00', exitDate: '2027-01-04T12:55:00+00:00', pnlDollar: 315, pnlDollarNet: 315 }
      const of = (code) => r2(CODE[code].book({ accounts: [hand], positions: [], trades: [trade], options: [], prices: row ? { THIN: row } : {}, marks: null, perf: {}, today: dayFor(code, stamp), sessionClosed: false, lastClosedSessionET: null }).today)
      out.push(`${stamp} row ${row ? `${row.price}, prev_close ${row.prev_close}, day_close ${row.day_close}` : 'none'}: now ${of('new')} | before the change ${of('old')} | right: 5 (51.50 against the last close, 51.00)`)
    }
    console.log(out.join('\n'))
    expect(out.length).toBe(2)
  })
})

describe('sold on Friday, looked at while the closes of the session before are not there yet', () => {
  it('prev_close 0.0 at a weekend', () => {
    const { sets } = load('live')
    vi.useFakeTimers({ toFake: ['Date'] })
    const stamp = '2026-12-19T12:00'
    vi.setSystemTime(NY(...stamp.split('T')))
    const trade = { id: 't', accountId: 'b', symbol: 'LIVE', side: 'Long', shares: 10, entryPrice: 20, exitPrice: 101, entryDate: '2026-12-01T17:00:00+00:00', exitDate: '2026-12-18T17:00:00+00:00', pnlDollar: 810, pnlDollarNet: 810 }
    const of = (code, set) => r2(CODE[code].book({ accounts: [hand], positions: [], trades: [trade], options: [], prices: { LIVE: sets[set][stamp].rows.LIVE }, marks: null, perf: {}, today: dayFor(code, stamp), sessionClosed: false, lastClosedSessionET: null }).today)
    console.log('maps there: now', of('new', 'zero_maps'), 'before', of('old', 'zero_maps'), '| maps warming: now', of('new', 'zero_nomaps'), 'before', of('old', 'zero_nomaps'))
    expect(of('new', 'zero_maps')).toBe(60)
  })
})

describe('the first seconds after 4:00', () => {
  it('bought in the last session, the row still the evening\'s', () => {
    const { sets } = load('live')
    vi.useFakeTimers({ toFake: ['Date'] })
    const mine = [pos({ symbol: 'LIVE', entryPrice: 100, entryDate: '2027-01-04T17:00:00+00:00' })]
    const was = sets.zero_maps['2027-01-05T03:59'].rows
    const out = []
    for (const [stamp, t] of [['2027-01-05T03:59', '03:59:30'], ['2027-01-05T04:00', '04:00:20']]) { vi.setSystemTime(new Date(`2027-01-05T${t}-05:00`)); out.push(`${t} ${say('new', stamp, mine, was).line} | before the change ${say('old', stamp, mine, was).line}`) }
    vi.setSystemTime(NY('2027-01-05', '04:10'))
    out.push(`04:10 ${say('new', '2027-01-05T04:10', mine, sets.zero_maps['2027-01-05T04:10'].rows).line}`)
    console.log(out.join('\n'))
    expect(out.length).toBe(3)
  })
})
