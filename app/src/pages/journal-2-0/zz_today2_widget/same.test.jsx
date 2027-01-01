// The same session is shown from its evening to the next trading day's 4:00: every tab, range and unit must say the same all that time.
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, it, vi } from 'vitest'
import { books, before, N, ny, out, typed } from './world.js'
import { writer } from '../../charts/widgets/portfolio/portfolioText'
import * as NV from '../../charts/widgets/portfolio/PortfolioViews'
import { todayET } from '../lib/tradingDay'
import { isTradingDay } from '../../../lib/marketClock/sessionCalendar'
afterEach(() => { cleanup(); vi.useRealTimers() })
const no = () => {}
const clean = (t) => t.replace(/\s+/g, ' ').replace(/Closed (today|[A-Z][a-z]{2} \d+)/g, 'Closed X').replace(/, 202\d/g, '').replace(/^Today(?=Sold|Bought)/, 'X')
const C = { '2026-12-16': 92, '2026-12-17': 95, '2026-12-18': 102, '2026-12-22': 96, '2026-12-23': 99, '2026-12-24': 103, '2026-12-29': 97, '2026-12-30': 95, '2026-12-31': 104, '2027-01-14': 97, '2027-01-15': 101 }
const broker = (now) => ({ id: 'b', name: 'B', balanceSource: 'broker', brokerCash: 5000, brokerTotalEquity: 5000 + 10 * 102, brokerBalanceSyncedAt: null })
/** What the broker's history holds: one value a session, and the day of today behind it. */
function perf(now, S, holidayRows) {
  const ser = []; for (let d = '2025-11-20'; d < S; d = N.addDays(d, 1)) if (isTradingDay(d) && (Number(d.slice(8)) % 3 === 0 || d > '2026-12-10')) ser.push({ date: d, value: 5000 + Number(d.slice(8)) * 11 + Number(d.slice(5, 7)) * 5 })
  const cal = todayET(now)
  if (cal > S) { ser.push({ date: S, value: 6020 }); if (holidayRows && !isTradingDay(cal) ) for (let d = N.addDays(S, 1); d <= cal; d = N.addDays(d, 1)) if (![0, 6].includes(new Date(`${d}T12:00Z`).getUTCDay())) ser.push({ date: d, value: 6020 }) }
  if (ser.at(-1).date < cal) ser.push({ date: cal, value: 6020 })
  return { b: { equitySeries: ser, flows: [] } }
}
describe('one session, one picture', () => {
  for (const [S, next] of [['2026-12-18', '2026-12-21'], ['2026-12-24', '2026-12-28'], ['2026-12-31', '2027-01-04'], ['2027-01-15', '2027-01-19']]) for (const holidayRows of [true, false]) it(`${S}, the server with days of its own on a holiday: ${holidayRows}`, async () => {
    vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true })
    const P = before(S), moments = [[S, '21:00']]
    for (let d = N.addDays(S, 1); d < next; d = N.addDays(d, 1)) moments.push([d, '00:30'], [d, '09:45'], [d, '12:00'], [d, '19:30'])
    moments.push([next, '00:10'], [next, '03:59'])
    const shots = []
    for (const [day, hm] of moments) {
      const now = ny(day, hm); vi.setSystemTime(now)
      const row = { price: C[S], prev_close: C[P], change_pct: (C[S] / C[P] - 1) * 100, day_close: C[S], market_closed: true, session_close_at: ny(S, '16:00').getTime() / 1000 }
      const pos = (o) => ({ symbol: 'AAA', side: 'Long', shares: 10, entryPrice: 90, entryDate: '2026-12-01T00:00:00Z', stopPrice: 85, ...o })
      const tr = (o) => ({ symbol: 'AAA', side: 'Long', shares: 5, entryPrice: 90, exitPrice: 100, entryDate: '2026-12-02T00:00:00Z', pnlDollar: 50, pnlDollarNet: 50, ...o })
      const b = books(now, { accounts: [typed, broker(now)], prices: { AAA: row }, perf: perf(now, S, holidayRows),
        positions: [pos({ id: 'p1', accountId: 'm', source: 'manual' }), pos({ id: 'p2', accountId: 'm', source: 'manual', entryPrice: C[S] - 1, entryDate: `${S}T00:00:00Z` }), pos({ id: 'p3', accountId: 'b', source: 'broker' })],
        trades: [tr({ id: 't1', accountId: 'm', exitDate: `${S}T00:00:00Z` }), tr({ id: 't2', accountId: 'm', exitDate: `${P}T00:00:00Z` }), tr({ id: 't3', accountId: 'b', exitDate: ny(S, '11:00').toISOString(), entryDate: ny(P, '11:00').toISOString() }), tr({ id: 't4', accountId: 'm', exitDate: '2026-03-06T00:00:00Z', entryDate: '2026-03-01T00:00:00Z' }), tr({ id: 't5', accountId: 'm', exitDate: '2025-12-30T00:00:00Z', entryDate: '2025-03-01T00:00:00Z' })] })
      const shot = {}
      for (const [name, View, more] of [['Overview', NV.Overview, {}], ['Overview %', NV.Overview, { view: { unit: 'pct' } }], ...['1W', '1M', '3M', 'YTD', 'ALL'].map((range) => [`line ${range}`, NV.Overview, { view: { range } }]), ['Positions', NV.Positions, {}], ['its picture', NV.PositionsPicture, {}], ['Calendar', NV.Calendar, {}], ['Calendar %', NV.Calendar, { view: { unit: 'pct' } }], ['the session’s list', NV.Calendar, { day: S }], ['the day before', NV.Calendar, { day: P, month: P.slice(0, 7) }], ['Risk', NV.Risk, {}]]) {
        cleanup()
        const props = { book: b.n, today: b.today, session: b.session, f: writer(), set: no, open: no, menu: no, add: no, edit: no, setBalance: no, setMonth: no, setDay: no, find: '', setFind: no, month: null, day: null, linked: null, ...more, view: { ...N.viewOf({}), ...more.view } }
        const el = render(<MemoryRouter><View {...props} /></MemoryRouter>).container
        let extra = ''
        if (name.startsWith('line')) {
          const svg = el.querySelector('svg[aria-label="Account value over time"]'); extra = [...svg.querySelectorAll('path')].map((p) => p.getAttribute('d') + p.getAttribute('stroke') + p.getAttribute('fill')).join()
          const pad = svg.parentElement; pad.getBoundingClientRect = () => ({ left: 0, width: 600 })
          for (const x of [0, 600]) { await act(async () => { fireEvent.pointerMove(pad, { clientX: x }) }); extra += ` [${x}: ${pad.querySelector('span')?.textContent}]` }
          shot[name] = clean(extra); continue
        }
        shot[name] = clean(el.textContent)
      }
      shots.push([`${day} ${hm}`, shot])
    }
    const first = shots[0][1]; let diffs = 0
    for (const [when, shot] of shots.slice(1)) for (const k of Object.keys(first)) if (shot[k] !== first[k]) { diffs++; if (diffs < 7) { let i = 0; while (shot[k][i] === first[k][i]) i++; out('SAME   differs', when, k, '|', first[k].slice(Math.max(0, i - 30), i + 60), '| now |', shot[k].slice(Math.max(0, i - 30), i + 60)) } }
    out('SAME', S, 'holiday rows', holidayRows, 'moments', shots.length, 'views', Object.keys(first).length, 'differences', diffs)
    for (const k of Object.keys(first).filter((x) => x.startsWith('line'))) out('SAME  ', k, first[k].replace(/^.*?( \[0)/, '$1'))
  }, 190000)
})
