// The broker's own marks as the server files them, sync after sync, over New Year and a Monday holiday: what "Today" says at every hour.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { before, books, N, ny, out, r2 } from './world.js'
import { isTradingDay } from '../../../lib/marketClock/sessionCalendar'
import { sessionState } from '../../../lib/marketClock/marketClock'
import { shownSessionET } from '../../../utils/marketSession'
import { todayET } from '../lib/tradingDay'
afterEach(() => vi.useRealTimers())
const days = []; for (let d = '2026-12-01'; d <= '2027-01-25'; d = N.addDays(d, 1)) days.push(d)
const close = { AAA: {}, BBB: {}, CCC: {} }
{ let a = 100, b = 60, c = 40; days.forEach((d, i) => { if (isTradingDay(d)) { a = r2(a * (1 + Math.sin(i * 2.3) * 0.03)); b = r2(b * (1 + Math.cos(i * 1.9) * 0.03)); c = r2(c * (1 + Math.sin(i * 3.1) * 0.03)) } close.AAA[d] = a; close.BBB[d] = b; close.CCC[d] = c }) }
const OFF = 0.03                                                   // the broker's closes are not the feed's to the cent
/** The session a reading is filed under (timeutil.session_day_et): `old` knows no holidays. */
const filed = (day, hm, old) => {
  const open = (d) => (old ? ![0, 6].includes(new Date(`${d}T12:00Z`).getUTCDay()) : isTradingDay(d))
  if (open(day) && hm >= '09:30') return day
  do day = N.addDays(day, -1); while (!open(day)); return day
}
/** A position's marks and the account's stamp after all syncs up to `now`. */
function synced(now, sym, old, plan) {
  let m = {}, at = null
  for (const d of days) for (const hm of plan(d)) {
    const t = ny(d, hm); if (t > now) return { m, at }
    const session = filed(d, hm, old), last = hm >= '16:00' && isTradingDay(d) ? d : before(d)
    const price = r2(hm > '09:30' && hm < '16:00' && isTradingDay(d) ? (close[sym][d] + close[sym][before(d)]) / 2 : close[sym][last] + OFF)
    if (m.brokerPriceSession && m.brokerPriceSession !== session) m = { ...m, brokerPricePrev: m.brokerPrice, brokerPrevSession: m.brokerPriceSession }
    m = { ...m, brokerPrice: price, brokerPriceSession: session }; at = t.toISOString()
  }
  return { m, at }
}
const PLANS = {
  'every night at 3:40': () => ['03:40'],
  'also at 12:00 and at 16:30': () => ['03:40', '12:00', '16:30'],
  'by hand at 17:30 only, on two days out of three': (d) => (Number(d.slice(8)) % 3 ? ['17:30'] : []),
  'a night in two': (d) => (Number(d.slice(8)) % 2 ? ['03:40'] : []),
}
function rowOf(sym, now) {
  const S = shownSessionET(now.getTime()), st = sessionState(now), P = before(S), c = close[sym]
  const last = (d) => ({ price: c[d], prev_close: c[before(d)], change_pct: 0, day_close: c[d], market_closed: true, session_close_at: ny(d, '16:00').getTime() / 1000, ext_session: null })
  if (st.isPremarket) return sym === 'BBB' ? last(P) : { price: r2((c[P] * 3 + c[S]) / 4), prev_close: c[P], change_pct: 0, day_close: null, ext_session: 'pre_market' }
  if (st.isOpen) return { price: r2((c[P] + c[S]) / 2), prev_close: c[P], change_pct: 0, day_close: 1, ext_session: null }
  return last(S)
}
describe('the broker’s marks', () => {
  for (const [name, plan] of Object.entries(PLANS)) for (const old of [true, false]) it(`${name}, a holiday is a day of its own: ${old}`, () => {
    vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true })
    const bad = {}, hit = (k, ...x) => { (bad[k] ||= []).push(x) }; let n = 0, preferred = 0; const control = { mid: 0, midShut: 0, old: 0 }
    for (const d of days.filter((x) => (x >= '2026-12-23' && x <= '2027-01-06') || (x >= '2027-01-14' && x <= '2027-01-20'))) for (const hm of ['00:30', '03:30', '03:59', '04:00', '08:00', '11:00', '12:30', '17:00', '18:00', '20:30', '23:30']) {
      const now = ny(d, hm); vi.setSystemTime(now); n++
      const S = shownSessionET(now.getTime()), P = before(S), px = Object.fromEntries(Object.keys(close).map((s) => [s, rowOf(s, now)]))
      const of = (sym) => synced(now, sym, old, plan), at = of('AAA').at
      const bought = now >= ny(S, '10:30')
      const pos = [
        { id: 'a', symbol: 'AAA', side: 'Long', shares: 10, entryPrice: 80, entryDate: '2026-11-02T15:00:00Z', ...of('AAA').m },
        { id: 'b', symbol: 'BBB', side: 'Short', shares: 5, entryPrice: 70, entryDate: '2026-11-02T15:00:00Z', ...of('BBB').m },
        ...(bought ? [{ id: 'c', symbol: 'CCC', side: 'Long', shares: 10, entryPrice: 41, entryDate: ny(S, '10:30').toISOString(), ...(at && new Date(at) > ny(S, '10:30') ? { brokerPrice: of('CCC').m.brokerPrice, brokerPriceSession: of('CCC').m.brokerPriceSession } : {}) }] : []),
      ].map((p) => ({ ...p, accountId: 'b', source: 'broker' }))
      const b = books(now, { accounts: [{ id: 'b', name: 'B', balanceSource: 'broker', brokerCash: 5000, brokerTotalEquity: 7000, brokerBalanceSyncedAt: at }], positions: pos, prices: px, perf: { b: { equitySeries: [], flows: [] } } })
      const is = 10 * (px.AAA.price - close.AAA[P]) - 5 * (px.BBB.price - close.BBB[P]) + (bought ? 10 * (px.CCC.price - 41) : 0)
      const rows = b.n.rows.reduce((x, r) => x + (r.day || 0), 0)
      if (b.clock.sessionClosed && at && new Date(at) >= ny(b.clock.lastClosedSessionET, '16:00')) preferred++
      if (Math.abs(rows - b.n.today) > 0.005) hit('rows and account', d, hm, r2(rows), r2(b.n.today))
      if (Math.abs(b.n.today - is) > 25 * 2 * OFF + 0.05) hit('today', d, hm, 'session', S, 'says', r2(b.n.today), 'is', r2(is), 'mid', r2(b.m.today), 'old', r2(b.o.today), pos[0].brokerPrevSession)
      if (Math.abs(b.m.today - is) > 25 * 2 * OFF + 0.05) { control.mid++; if (b.clock.sessionClosed) control.midShut++ }
      if (Math.abs(b.o.today - is) > 25 * 2 * OFF + 0.05) control.old++
      if (Math.abs(b.n.days.get(S) - b.n.today) > 0.005) hit('cell', d, hm)
    }
    out('MARKS', name, '| a holiday of its own', old, '| moments', n, 'at the broker’s marks', preferred, '| control: wrong before the newest commit', control.mid, 'of them while shut', control.midShut, 'wrong before the change', control.old, '| faults now', JSON.stringify(Object.fromEntries(Object.entries(bad).map(([k, v]) => [k, v.length]))))
    for (const [k, v] of Object.entries(bad)) for (const x of v.slice(0, 6)) out('MARKS   ', k, JSON.stringify(x))
    expect(n).toBe(22 * 11)
  }, 190000)
})
void todayET
