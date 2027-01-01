// Options in a broker account, beside shares and an account typed in by hand: the rows, the account and the calendar must agree at every hour.
import { cleanup, render } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { before, books, N, ny, out, r2, stockRow, typed } from './world.js'
import { writer } from '../../charts/widgets/portfolio/portfolioText'
import * as NV from '../../charts/widgets/portfolio/PortfolioViews'
import { isTradingDay } from '../../../lib/marketClock/sessionCalendar'
import { shownSessionET } from '../../../utils/marketSession'
import { todayET } from '../lib/tradingDay'
afterEach(() => { cleanup(); vi.useRealTimers() })
const no = () => {}
const draw = (b, View, more = {}) => {
  cleanup()
  const props = { book: b.n, today: b.today, session: b.session, f: writer(), set: no, open: no, menu: no, add: no, edit: no, setBalance: no, setMonth: no, setDay: no, find: '', setFind: no, month: null, day: null, linked: null, view: N.viewOf({}), ...more }
  return render(<MemoryRouter><View {...props} /></MemoryRouter>).container.textContent.replace(/\s+/g, ' ')
}
const days = []; for (let d = '2026-11-20'; d <= '2027-01-25'; d = N.addDays(d, 1)) days.push(d)
// what the option and the stock were worth at each session's close
const opt = {}, stock = {}; let a = 5, s = 50; for (const d of days) { if (isTradingDay(d)) { a = r2(a * (1 + Math.sin(a * 91 + d.charCodeAt(9)) * 0.08)); s = r2(s * (1 + Math.cos(s * 17 + d.charCodeAt(9)) * 0.02)) } opt[d] = a; stock[d] = s }
const leg = (o) => ({ legIndex: 0, side: 'buy', contractType: 'call', strike: 50, expiration: '2027-06-18', qty: 2, entryPrice: 4, ...o })
const call = (o) => ({ accountId: 'b', underlying: 'CCC', strategyType: 'long_call', status: 'open', source: 'broker', entryDate: '2026-11-23T15:00:00Z', netEntry: 800, fees: 0, legs: [leg()], ...o })
/** The server's marks of an option at a moment: the session shown's price, and the close before it. */
function marksAt(now, list) {
  const S = shownSessionET(now.getTime()), P = before(S)
  const m = {}
  for (const o of list) { const sign = o.legs[0].side === 'buy' ? 1 : -1; m[o.id] = { mark: opt[S], prevClose: opt[P], currentValue: r2(sign * 2 * opt[S] * 100), prevCloseValue: r2(sign * 2 * opt[P] * 100), entryEstimated: o.entryEstimated === true } }
  return m
}
describe('options', () => {
  it('open, carried in, short, opened in the session, sold in it: rows, account, tile, cell and list', () => {
    vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true })
    let n = 0; const bad = []
    for (const d of days.filter((x) => x >= '2026-12-16' && x <= '2027-01-20')) for (const hm of ['00:30', '03:59', '04:00', '11:00', '17:00', '21:00']) {
      const now = ny(d, hm); vi.setSystemTime(now)
      const S = shownSessionET(now.getTime()), P = before(S)
      const open = [
        call({ id: 'o1' }),
        call({ id: 'o2', entryEstimated: true, entryDate: ny(S, '10:00').toISOString(), netEntry: 300 }),                                  // only seen in the broker's list
        call({ id: 'o3', strategyType: 'short_call', legs: [leg({ side: 'sell' })], netEntry: -900 }),
        call({ id: 'o4', entryDate: ny(S, '10:00').toISOString(), netEntry: r2(2 * opt[S] * 100 - 30) }),                                  // bought in the session shown
      ]
      const closed = [
        call({ id: 'c1', status: 'closed', closedAt: ny(S, '12:00').toISOString(), pnlDollar: 120, netExit: 920 }),
        call({ id: 'c2', status: 'closed', closedAt: ny(P, '12:00').toISOString(), pnlDollar: 60, netExit: 860 }),
        { ...call({ id: 'c3', status: 'closed', closedAt: `${S}T00:00:00Z`, pnlDollar: -45, netExit: 755 }), accountId: 'm', source: 'manual' },
        { ...call({ id: 'c4' }), accountId: 'm', source: 'manual', entryDate: `${S}T00:00:00Z` },                                            // typed in: no mark, so no figure
      ]
      const marks = marksAt(now, open)
      const row = stockRow(now, stock, stock[S])
      const pos = { id: 'p1', accountId: 'b', symbol: 'CCC', side: 'Long', shares: 10, entryPrice: 45, entryDate: '2026-11-23T15:00:00Z', source: 'broker', stopPrice: 40 }
      const worth = 3000 + 10 * row.price + Object.values(marks).reduce((x, m) => x + m.currentValue, 0)
      const ser = days.filter((x) => isTradingDay(x) && x < S && x >= '2026-11-20').map((date, i) => ({ date, value: 4000 + i * 7 })); ser.push({ date: todayET(now), value: r2(worth) })
      const b = books(now, { accounts: [typed, { id: 'b', name: 'B', balanceSource: 'broker', brokerCash: 3000, brokerTotalEquity: r2(worth) }], positions: [pos], trades: [], options: [...open, ...closed], prices: { CCC: row }, marks, perf: { b: { equitySeries: ser, flows: [] } } })
      n++
      const q = 200 * (opt[S] - opt[P])
      const is = r2(q + q - q + 30 + 10 * (row.price - row.prev_close) + 120 - 45)
      const rows = r2(b.n.rows.reduce((x, r) => x + (r.day || 0), 0))
      const note = (k, ...x) => bad.push([k, d, hm, ...x])
      if (Math.abs(b.n.today - is) > 0.02) note('today', r2(b.n.today), is)
      if (Math.abs(rows + 75 - b.n.today) > 0.02) note('rows', rows, r2(b.n.today))
      if (Math.abs(b.n.days.get(S) - b.n.today) > 0.005) note('cell', r2(b.n.days.get(S)), r2(b.n.today))
      const shut = b.n.closedToday.map((t) => t.id).sort().join()
      if (shut !== 'oc1,oc3') note('closed', shut)
      const list = draw(b, NV.Calendar, { day: S }), listP = draw(b, NV.Calendar, { day: P, month: P.slice(0, 7) })
      const count = (t) => (t.match(/Sold 2 at/g) || []).length
      if (count(list) !== 2 || count(listP) !== 1) note('lists', count(list), count(listP))
      const over = draw(b, NV.Overview), money = `${b.n.today < 0 ? '−' : '+'}$${Math.abs(b.n.today).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
      if (!over.includes(money)) note('hero', money, over.slice(0, 90))
      if (/NaN|undefined|Infinity/.test(over + list + draw(b, NV.Positions) + draw(b, NV.PositionsPicture) + draw(b, NV.Activity) + draw(b, NV.Risk))) note('a word that is no figure')
    }
    out('OPT moments', n, 'faults', bad.length); for (const x of bad.slice(0, 12)) out('OPT  ', JSON.stringify(x))
    expect(bad).toEqual([])
  }, 190000)
})
