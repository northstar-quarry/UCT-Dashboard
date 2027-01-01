// A broker account alone and beside one typed in by hand, over New Year and a Monday holiday: every figure that stands twice, as drawn.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { before, books, N, ny, out, r2, typed } from './world.js'
import { calendar, overview } from './views.jsx'
import { isTradingDay } from '../../../lib/marketClock/sessionCalendar'
import { sessionState } from '../../../lib/marketClock/marketClock'
import { shownSessionET } from '../../../utils/marketSession'
import { todayET } from '../lib/tradingDay'
afterEach(() => vi.useRealTimers())
let seed = 23; const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
const days = []; for (let d = '2026-11-20'; d <= '2027-02-01'; d = N.addDays(d, 1)) days.push(d)
const SYMS = ['AAA', 'BBB', 'CCC', 'DDD']
const close = {}; for (const s of SYMS) { close[s] = {}; let c = 80 + rnd() * 60; for (const d of days) { if (isTradingDay(d)) c = r2(c * (1 + (rnd() - 0.5) * 0.06)); close[s][d] = c } }
const coinAt = {}; { let c = 1000; for (const d of days) { c = r2(c * (1 + (rnd() - 0.5) * 0.08)); coinAt[d] = c } }
const trades = []
days.forEach((d, i) => {
  if (i < 8) return
  for (let k = 0; k < Math.floor(rnd() * 3); k++) {                              // by hand: shares and a coin, on every day of the week
    const coin = rnd() < 0.35, sym = coin ? 'BTCUSD' : SYMS[Math.floor(rnd() * 4)], q = coin ? 1 : 10
    const en = (coin ? 900 : 70) + Math.round(rnd() * 4000) / 100, ex = coin ? coinAt[d] : close[sym][d]
    trades.push({ id: `m${i}_${k}`, accountId: 'm', symbol: sym, side: 'Long', shares: q, entryPrice: en, exitPrice: ex, entryDate: `${N.addDays(d, -Math.floor(rnd() * 8))}T00:00:00Z`, exitDate: `${d}T00:00:00Z`, pnlDollar: r2(q * (ex - en)), pnlDollarNet: r2(q * (ex - en)) })
  }
  if (isTradingDay(d) && rnd() < 0.6) {                                          // at the broker: shares in the session, some in the evening
    const sym = SYMS[Math.floor(rnd() * 4)], en = 70 + Math.round(rnd() * 4000) / 100, ex = close[sym][d], hm = rnd() < 0.3 ? '19:30' : '11:00'
    trades.push({ id: `b${i}`, accountId: 'b', symbol: sym, side: 'Long', shares: 10, entryPrice: en, exitPrice: ex, entryDate: ny(before(d), '11:00').toISOString(), exitDate: ny(d, hm).toISOString(), pnlDollar: r2(10 * (ex - en)), pnlDollarNet: r2(10 * (ex - en)), source: 'broker' })
  }
})
const positions = [
  { id: 'p1', accountId: 'm', symbol: 'AAA', side: 'Long', shares: 20, entryPrice: 90, entryDate: '2026-10-10T00:00:00Z', source: 'manual', stopPrice: 80 },
  { id: 'p2', accountId: 'm', symbol: 'BTCUSD', side: 'Long', shares: 1, entryPrice: 700, entryDate: '2026-10-10T00:00:00Z', source: 'manual' },
  { id: 'p3', accountId: 'b', symbol: 'CCC', side: 'Long', shares: 15, entryPrice: 80, entryDate: '2026-10-12T15:00:00Z', source: 'broker', stopPrice: 70 },
  { id: 'p4', accountId: 'b', symbol: 'DDD', side: 'Short', shares: 5, entryPrice: 120, entryDate: '2026-10-12T15:00:00Z', source: 'broker' },
]
function rows(now) {
  const S = shownSessionET(now.getTime()), st = sessionState(now), P = before(S), o = {}
  for (const s of SYMS) {
    const c = close[s], last = (d) => ({ price: c[d], prev_close: c[before(d)], change_pct: (c[d] / c[before(d)] - 1) * 100, day_close: c[d], market_closed: true, session_close_at: ny(d, '16:00').getTime() / 1000, ext_session: null })
    if (st.isPremarket) o[s] = s === 'DDD' || s === 'CCC' ? last(P) : { price: r2((c[P] * 3 + c[S]) / 4), prev_close: c[P], change_pct: 0, day_close: null, ext_session: 'pre_market' }
    else if (st.isOpen) o[s] = { price: r2((c[P] + c[S]) / 2), prev_close: c[P], change_pct: 0, day_close: 1, ext_session: null }
    else o[s] = last(S)
  }
  const u = now.toISOString().slice(0, 10)
  o.BTCUSD = { price: r2((coinAt[u] + coinAt[N.addDays(u, 1)]) / 2), prev_close: coinAt[u], asset_class: 'crypto', change_pct: 0 }
  return o
}
const FLOWS = [{ date: '2026-12-26', amount: 700 }, { date: '2026-12-31', amount: -300 }, { date: '2027-01-02', amount: 400 }, { date: '2027-01-18', amount: 250 }]
const K = 7000, WITH_FLOWS = process.env.NO_FLOWS !== '1'
const flowsTo = (day) => (WITH_FLOWS ? FLOWS.filter((f) => f.date <= day).reduce((a, f) => a + f.amount, 0) : 0)
const atBroker = trades.filter((t) => t.accountId === 'b')
/** The broker account at the close of a session. */
const worth = (day) => r2(K + flowsTo(day) + 15 * close.CCC[day] - 5 * close.DDD[day] + atBroker.filter((t) => todayET(new Date(t.entryDate)) <= day).reduce((a, t) => { const e = todayET(new Date(t.exitDate)); return a + 10 * (close[t.symbol][e < day ? e : day] - t.entryPrice) }, 0))
/** The broker's history: one reading a session, on the server as it is also one under a weekday holiday, and the day of today behind it. */
function history(now, S, oldServer, value) {
  const ser = [], cal = todayET(now)
  days.forEach((d, i) => { const wd = new Date(`${d}T12:00Z`).getUTCDay(); if (d >= S && d >= cal) return; if (isTradingDay(d) || (oldServer && wd && wd < 6 && d < cal)) ser.push({ date: d, value: worth(isTradingDay(d) ? d : before(d)) }) }); void 0
  ser.push({ date: cal, value })
  return { equitySeries: ser.filter((p) => p.date <= cal), flows: WITH_FLOWS ? FLOWS.filter((f) => f.date <= cal) : [] }
}
const num = (t) => (t == null ? NaN : Number(t.replace('−', '-').replace(/[+$,%]/g, '')))
const HOURS = ['00:30', '03:59', '04:00', '08:00', '11:00', '17:00', '19:30', '21:00', '23:59']
describe('figures that stand twice', () => {
  for (const [name, ids] of [['the broker alone', ['b']], ['both', ['m', 'b']]]) for (const oldServer of [true, false]) it(`${name}, a holiday has a reading of its own: ${oldServer}`, () => {
    vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true })
    const bad = {}, hit = (k, ...x) => { (bad[k] ||= []).push(x) }; let n = 0
    for (const d of days.filter((x) => (x >= '2026-12-30' && x <= '2027-01-06') || (x >= '2027-01-15' && x <= '2027-01-20'))) for (const hm of HOURS) {
      const now = ny(d, hm); vi.setSystemTime(now)
      const S = shownSessionET(now.getTime()), px = rows(now)
      const have = trades.filter((t) => ids.includes(t.accountId) && (t.accountId === 'm' ? t.exitDate.slice(0, 10) <= todayET(now) : new Date(t.exitDate) <= now))
      const held = ids.includes('b') ? atBroker.filter((t) => new Date(t.entryDate) <= now && new Date(t.exitDate) > now).map((t) => ({ id: `h${t.id}`, accountId: 'b', symbol: t.symbol, side: 'Long', shares: 10, entryPrice: t.entryPrice, entryDate: t.entryDate, source: 'broker' })) : []
      const cash = r2(K + flowsTo(todayET(now)) + atBroker.filter((t) => new Date(t.exitDate) <= now).reduce((a, t) => a + t.pnlDollar, 0) - held.reduce((a, p) => a + 10 * p.entryPrice, 0))
      const value = r2(cash + 15 * px.CCC.price - 5 * px.DDD.price + held.reduce((a, p) => a + 10 * px[p.symbol].price, 0))
      const acc = { id: 'b', name: 'B', balanceSource: 'broker', brokerCash: cash, brokerTotalEquity: value }
      const b = books(now, { accounts: ids.map((i) => (i === 'm' ? typed : acc)), positions: [...positions.filter((p) => ids.includes(p.accountId)), ...held], trades: have, prices: px, perf: { b: history(now, S, oldServer, value) } })
      n++
      const usd = overview(b, 'n'), pct = overview(b, 'n', { view: { unit: 'pct' } }), dd = String(Number(S.slice(8)))
      const c = calendar(b, 'n', { day: S }), cp = calendar(b, 'n', { view: { unit: 'pct' } })
      const near = (k, x, y, by = 1.01) => { if (!(Math.abs(num(x) - num(y)) <= by)) hit(k, d, hm, x, y) }
      near('Today $ / cell', usd.day, c.cells[dd]); near('Today % / cell', pct.day, cp.cells[dd], 0.001)
      near('hero / Today', usd.hero.split(' ')[0], usd.day, 0.01)
      near('month $', usd.month, c.month); near('month %', pct.month, cp.month, 0.001)
      const mon = N.mondayOf(S)
      if (mon.slice(0, 7) === N.addDays(mon, 4).slice(0, 7)) { const i = N.monthWeeks(b.n.days, S.slice(0, 7), S).filter((w) => w.v != null).length - 1; near('week $', usd.week, c.weeks[i]); near('week %', pct.week, cp.weeks[i], 0.001) }
      // the head of the clicked day is its cell; what stands under it adds up to it
      const head = b.n.days.get(S), lines = b.n.closedToday.reduce((a, t) => a + t.pnl, 0), rest = c.rest ? num(c.rest.replace('Everything else that day', '')) : 0
      if (Math.abs(lines + rest - head) > 0.011) hit('lines and the rest', d, hm, r2(lines), rest, r2(head))
      if (c.lines.length !== b.n.closedToday.length) hit('lines drawn', d, hm, c.lines.length, b.n.closedToday.length)
      // the year: the sum of its months, each as the calendar says it
      const y = S.slice(0, 4), months = [...new Set([...b.n.days.keys()].map((x) => x.slice(0, 7)))].filter((m) => m.startsWith(y))
      const sum = months.reduce((a, m) => a + num(calendar(b, 'n', { month: m }).month), 0)
      if (Math.abs(sum - num(usd.year)) > months.length) hit('the year and its months', d, hm, sum, usd.year)
      if (Math.abs(b.n.curve.at(-1).value - b.n.value) > 0.005 || usd.points < 2) hit('the line', d, hm, usd.points)
      // once each, over the lists of all days
      const seen = [...b.n.days.keys()].flatMap((x) => (x === S ? b.n.closedToday : b.n.done.filter((t) => t.closed < S && N.sessionOf(t.closed) === x)).map((t) => t.id))
      const own = have.filter((t) => t.accountId === 'm' || b.n.days.has(N.sessionOf(t.exitDate.slice(0, 10)))).length
      if (new Set(seen).size !== seen.length) hit('a trade twice', d, hm)
      if (seen.length < own) hit('a trade nowhere', d, hm, seen.length, own)
      if (/NaN|undefined|Infinity/.test(c.text + cp.text)) hit('no figure', d, hm)
    }
    out('MIX', WITH_FLOWS ? 'money in and out' : 'no money in or out', name, 'holiday readings', oldServer, 'moments', n, 'faults', JSON.stringify(Object.fromEntries(Object.entries(bad).map(([k, v]) => [k, v.length]))))
    for (const [k, v] of Object.entries(bad)) out('MIX   ', k, JSON.stringify(v.slice(0, 5)))
    expect(n).toBe(126)
  }, 190000)
})
