// Today and the past days against a sum worked out on its own, hour by hour, typed and broker accounts, both servers.
import { afterEach, describe, it, vi } from 'vitest'
import { before, books, N, ny, out, r2, typed } from './world.js'
import { isTradingDay } from '../../../lib/marketClock/sessionCalendar'
import { sessionState } from '../../../lib/marketClock/marketClock'
import { shownSessionET } from '../../../utils/marketSession'
import { todayET } from '../lib/tradingDay'
afterEach(() => vi.useRealTimers())
let seed = 11; const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
const days = []; for (let d = '2026-10-20'; d <= '2027-02-10'; d = N.addDays(d, 1)) days.push(d)
const SYMS = ['AAA', 'BBB', 'CCC', 'DDD']
const close = {}; for (const s of SYMS) { close[s] = {}; let c = 80 + rnd() * 60; for (const d of days) { if (isTradingDay(d)) c = Math.round(c * (1 + (rnd() - 0.5) * 0.06) * 100) / 100; close[s][d] = c } }
const QUIET = new Set(['CCC', 'DDD'])           // no trade before 9:30
const rowOf = (s, now) => {
  const S = shownSessionET(now.getTime()), st = sessionState(now), P = before(S), c = close[s]
  const last = (d) => ({ price: c[d], prev_close: c[before(d)], change_pct: 0, day_close: c[d], market_closed: true, session_close_at: ny(d, '16:00').getTime() / 1000, ext_session: null })
  if (st.isPremarket) return QUIET.has(s) ? last(P) : { price: r2((c[P] * 3 + c[S]) / 4), prev_close: c[P], change_pct: 0, day_close: null, ext_session: 'pre_market' }
  if (st.isOpen) return { price: r2((c[P] + c[S]) / 2), prev_close: c[P], change_pct: 0, day_close: 1, ext_session: null }
  return { ...last(S), ...(st.isExtended ? { market_closed: undefined, session_close_at: undefined, ext_session: 'post_market', ext_price: c[S] } : {}) }
}
const HOURS = ['00:30', '03:59', '04:00', '08:00', '11:00', '17:00', '19:30', '21:00', '23:59']
// what happens to the account: a lot of 10 bought on day `b` at the close of the day, sold on day `e` at its close
const lots = []; let id = 0
for (const d of days) if (isTradingDay(d) && d > '2026-10-25' && rnd() < 0.9) { const s = SYMS[Math.floor(rnd() * 4)], hold = Math.floor(rnd() * 6); let e = d; for (let i = 0; i < hold; i++) { do e = N.addDays(e, 1); while (!isTradingDay(e)) } lots.push({ id: `l${id++}`, s, b: d, e, dir: rnd() < 0.2 ? -1 : 1, in: r2(close[s][d] * (1 + (rnd() - 0.5) * 0.01)), out: r2(close[s][e] * (1 + (rnd() - 0.5) * 0.01)) }) }
const FLOWS = [{ date: '2026-12-26', amount: 700 }, { date: '2026-12-31', amount: -300 }, { date: '2027-01-02', amount: 400 }]
/** At `now`: the lot is not there yet, open, or sold (bought at 12:00 and sold at 15:00 of its days). */
const at = (l, now) => (now < ny(l.b, '12:00') ? 'no' : now < ny(l.e, '15:00') || (l.e === l.b && now < ny(l.e, '15:00')) ? 'open' : 'sold')
function state(now, kind, oldServer) {
  const S = shownSessionET(now.getTime()), cal = todayET(now), prices = Object.fromEntries(SYMS.map((s) => [s, rowOf(s, now)]))
  const positions = [], trades = []
  let truth = 0, cash = 20000, real = 0
  for (const l of lots) {
    const w = at(l, now); if (w === 'no') continue
    const P = before(S), px = prices[l.s].price, src = kind === 'b' ? 'broker' : 'manual'
    const open = { id: l.id, accountId: kind, symbol: l.s, side: l.dir < 0 ? 'Short' : 'Long', shares: 10, entryPrice: l.in, entryDate: kind === 'b' ? ny(l.b, '12:00').toISOString() : `${l.b}T00:00:00Z`, source: src }
    cash -= l.dir * 10 * l.in
    if (w === 'open') { positions.push(open); truth += l.dir * 10 * (px - (l.b === S ? l.in : close[l.s][P])) }
    else {
      const pnl = r2(l.dir * 10 * (l.out - l.in)); cash += l.dir * 10 * l.out; real += pnl
      trades.push({ ...open, exitPrice: l.out, exitDate: kind === 'b' ? ny(l.e, '15:00').toISOString() : `${l.e}T00:00:00Z`, pnlDollar: pnl, pnlDollarNet: pnl })
      if (l.e === S) truth += l.b === S ? pnl : l.dir * 10 * (l.out - close[l.s][P])
    }
  }
  return { S, cal, prices, positions, trades, truth: r2(truth), cash, real }
}
/** What the broker account was worth at the close of a session, its money in and out counted from the day it is dated. */
const known = new Map()
const worth = (day) => { if (!known.has(day)) known.set(day, worthOf(day)); return known.get(day) }
const worthOf = (day) => { const st = state(ny(day, '18:00'), 'b'); return st.cash + st.positions.reduce((a, p) => a + (p.side === 'Short' ? -1 : 1) * 10 * close[p.symbol][day], 0) + FLOWS.filter((f) => f.date <= day).reduce((a, f) => a + f.amount, 0) }
function series(now, oldServer) {
  const cal = todayET(now), out = new Map()
  // the sync of 3:40 each day files the last session's close: under that session, or under a weekday holiday (the server as it is)
  for (const d of days) { if (d > cal || ny(d, '03:40') > now) break; let day = N.addDays(d, -1); while ([0, 6].includes(new Date(`${day}T12:00Z`).getUTCDay()) || (!oldServer && !isTradingDay(day))) day = N.addDays(day, -1); if (day >= '2026-10-26') out.set(day, worth(N.sessionOf(day))) }
  return [...out].map(([date, value]) => ({ date, value: r2(value) }))
}
describe('against a sum of its own', () => {
  for (const kind of ['b']) for (const oldServer of [true, false]) it(`${kind} old server ${oldServer}`, () => {
    vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true })
    let n = 0; const bad = {}
    const hit = (name, ...x) => { (bad[name] ||= []).push(x) }
    for (const d of days.filter((x) => x >= '2026-12-14' && x <= '2027-01-20')) for (const hm of HOURS) {
      const now = ny(d, hm); vi.setSystemTime(now)
      const st = state(now, kind, oldServer), flows = FLOWS.filter((f) => f.date <= st.cal)
      const cash = r2(st.cash + flows.reduce((a, f) => a + f.amount, 0))
      const acc = kind === 'm' ? typed : { id: 'b', name: 'B', balanceSource: 'broker', brokerCash: cash, brokerTotalEquity: r2(cash + st.positions.reduce((a, p) => a + (p.side === 'Short' ? -1 : 1) * 10 * st.prices[p.symbol].price, 0)) }
      const ser = kind === 'm' ? [] : series(now, oldServer)
      if (kind === 'b' && (ser.at(-1)?.date ?? '') < st.cal) ser.push({ date: st.cal, value: acc.brokerTotalEquity })
      const b = books(now, { accounts: [acc], positions: st.positions, trades: st.trades, prices: st.prices, perf: { b: { equitySeries: ser, flows } } })
      n++
      if (Math.abs(b.n.today - st.truth) > 0.02) hit('today', d, hm, b.session, 'says', r2(b.n.today), 'is', st.truth)
      // the past days
      for (const day of days.filter((x) => isTradingDay(x) && x >= '2026-12-01' && x < b.session)) {
        const is = kind === 'm' ? st.trades.filter((t) => t.exitDate.slice(0, 10) === day).reduce((a, t) => a + t.pnlDollar, 0)
          : worth(day) - worth(before(day)) - FLOWS.filter((f) => f.date > before(day) && f.date <= day).reduce((a, f) => a + f.amount, 0)
        const says = b.n.days.get(day) ?? 0
        if (Math.abs(says - is) > 0.02) hit('past day', d, hm, 'day', day, 'says', r2(says), 'is', r2(is))
      }
      const sum = [...b.n.days].reduce((a, [, v]) => a + v, 0)
      if (Math.abs(b.n.curve.at(-1).value - b.n.value) > 0.01) hit('last point', d, hm)
      if (b.n.curve.some((p, i, a) => i && p.date <= a[i - 1].date)) hit('points out of order', d, hm)
      void sum
    }
    out('TRUTH', kind, 'old server', oldServer, 'moments', n, 'faults', Object.fromEntries(Object.entries(bad).map(([k, v]) => [k, v.length])))
    for (const [k, v] of Object.entries(bad)) for (const x of v.slice(0, 6)) out('TRUTH   ', k, JSON.stringify(x))
  }, 190000)
})
