import { afterEach, describe, it, vi } from 'vitest'
import { books, before, N, ny, out, r2, typed } from './world.js'
import { overview, calendar } from './views.jsx'
import { isTradingDay } from '../../../lib/marketClock/sessionCalendar'
import { sessionState } from '../../../lib/marketClock/marketClock'
import { shownSessionET } from '../../../utils/marketSession'
import { todayET } from '../lib/tradingDay'
afterEach(() => vi.useRealTimers())
// a repeatable dice
let seed = 7; const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
const days = []; for (let d = '2026-10-20'; d <= '2027-02-10'; d = N.addDays(d, 1)) days.push(d)
const SYMS = ['AAA', 'BBB', 'CCC', 'DDD']
const close = {}; for (const s of SYMS) { close[s] = {}; let c = 80 + rnd() * 60; for (const d of days) { if (isTradingDay(d)) c = Math.round(c * (1 + (rnd() - 0.5) * 0.06) * 100) / 100; close[s][d] = c } }
const coinAt = {}; { let c = 1000; for (const d of days) { c = Math.round(c * (1 + (rnd() - 0.5) * 0.08) * 100) / 100; coinAt[d] = c } }   // at 0:00 UTC of that day
const trades = []
days.forEach((d, i) => {
  if (i < 12) return
  const n = Math.floor(rnd() * 3)
  for (let k = 0; k < n; k++) {
    const coin = rnd() < 0.3, sym = coin ? 'BTCUSD' : SYMS[Math.floor(rnd() * 4)]
    const en = (coin ? 900 : 70) + Math.round(rnd() * 4000) / 100, held = Math.floor(rnd() * 8), ex = coin ? coinAt[d] : close[sym][d]
    const dir = rnd() < 0.25 ? -1 : 1, q = coin ? 1 : 10
    trades.push({ id: `t${i}_${k}`, accountId: 'm', symbol: sym, side: dir < 0 ? 'Short' : 'Long', shares: q, entryPrice: en, exitPrice: ex, entryDate: `${N.addDays(d, -held)}T00:00:00Z`, exitDate: `${d}T00:00:00Z`, pnlDollar: r2(dir * q * (ex - en)), pnlDollarNet: r2(dir * q * (ex - en)) })
  }
})
const positions = [{ id: 'p1', accountId: 'm', symbol: 'AAA', side: 'Long', shares: 20, entryPrice: 90, entryDate: '2026-10-10T00:00:00Z', source: 'manual', stopPrice: 80 }, { id: 'p2', accountId: 'm', symbol: 'DDD', side: 'Short', shares: 5, entryPrice: 120, entryDate: '2026-10-12T00:00:00Z', source: 'manual' }]
function rows(now) {
  const S = shownSessionET(now.getTime()), st = sessionState(now), P = before(S), PP = before(P), o = {}
  for (const s of SYMS) {
    const c = close[s], lastRow = (d) => ({ price: c[d], prev_close: c[before(d)], change_pct: 0, day_close: c[d], market_closed: true, session_close_at: ny(d, '16:00').getTime() / 1000, ext_session: null })
    if (st.isPremarket) o[s] = s === 'DDD' || s === 'CCC' ? lastRow(P) : { price: r2((c[P] * 3 + c[S]) / 4), prev_close: c[P], change_pct: 0, day_close: null, ext_session: 'pre_market' }
    else if (st.isOpen) o[s] = { price: r2((c[P] + c[S]) / 2), prev_close: c[P], change_pct: 0, day_close: 1, ext_session: null }
    else o[s] = lastRow(S)
    void PP
  }
  const u = now.toISOString().slice(0, 10)
  o.BTCUSD = { price: r2((coinAt[u] + (coinAt[N.addDays(u, 1)] ?? coinAt[u])) / 2), prev_close: coinAt[u], asset_class: 'crypto', change_pct: 0 }
  return o
}
const HOURS = ['00:30', '03:59', '04:00', '08:00', '11:00', '17:00', '19:30', '21:00', '23:59']
const run = (k, from, to, say) => {
  const bad = {}, hit = (name, ...x) => { (bad[name] ||= []).push(x) }; let n = 0
  for (const d of days.filter((x) => x >= from && x <= to)) for (const hm of HOURS) {
    const now = ny(d, hm); vi.setSystemTime(now)
    const cal = todayET(now), have = trades.filter((t) => t.exitDate.slice(0, 10) <= cal)
    const b = books(now, { accounts: [typed], positions, trades: have, prices: rows(now) }), session = k === 'o' ? b.today : b.session
    n++
    const usd = overview(b, k, { view: { unit: 'usd' } }), pct = overview(b, k, { view: { unit: 'pct' } })
    const S = N.sessionOf(session), dd = String(Number(S.slice(8)))
    const c = calendar(b, k, { view: { unit: 'usd' }, day: S }), cp = calendar(b, k, { view: { unit: 'pct' } })
    const whole = (t) => t == null ? null : t.replace(/\.\d\d$/, '')
    const round = (t) => { const v = Number(t.replace('−', '-').replace(/[+$,]/g, '')); return Math.round(v) }
    if (!usd.hero.startsWith(r2(b[k].today) === 0 ? '$0.00' : (b[k].today > 0 ? '+' : '−'))) hit('hero sign', d, hm, usd.hero)
    if (Math.abs(round(usd.day) - round(c.cells[dd] ?? 'x')) > 1) hit('tile Today $ / cell', d, hm, usd.day, c.cells[dd])
    if (pct.day !== cp.cells[dd]) hit('tile Today % / cell', d, hm, pct.day, cp.cells[dd])
    if (Math.abs(round(usd.month) - round(c.month)) > 1) hit('month $', d, hm, usd.month, c.month)
    if (pct.month !== cp.month) hit('month %', d, hm, pct.month, cp.month)
    const mon = N.mondayOf(S), fri = N.addDays(mon, 4)
    if (mon.slice(0, 7) === fri.slice(0, 7)) { if (Math.abs(round(usd.week) - round(c.weeks.at(-1) ?? 'x')) > 1) hit('week $', d, hm, usd.week, c.weeks.at(-1)); if (pct.week !== cp.weeks.at(-1)) hit('week %', d, hm, pct.week, cp.weeks.at(-1)) }
    // every trade once over the lists of the months that hold one
    const seen = []
    for (const m of ['2026-10', '2026-11', '2026-12', '2027-01', '2027-02']) for (const [x] of b[k].days) if (x.slice(0, 7) === m) { const cc = calendar(b, k, { month: m, day: x }); seen.push(...cc.lines) }
    if (d.endsWith('5') && seen.length !== have.length) hit('trades in lists', d, hm, seen.length, have.length)
    void whole
  }
  out('GRID', k, 'moments', n); for (const [name, l] of Object.entries(bad)) out('GRID  ', k, name, l.length, JSON.stringify(l.slice(0, 4)))
}
describe('a typed account, every figure twice', () => {
  for (const k of ['n', 'o']) it(`version ${k}`, () => { vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true }); run(k, '2026-12-14', '2026-12-29') }, 190000)
})
