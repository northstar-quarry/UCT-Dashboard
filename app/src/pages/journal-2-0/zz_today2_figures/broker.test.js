// Throw-away: the same walk at night, at weekends and on holidays with the broker's own marks, kept and rolled as the server does.
import fs from 'node:fs'
import { afterEach, it, expect, vi } from 'vitest'
import { isTradingDay } from '../../../lib/marketClock/sessionCalendar'
import { preferBrokerMarks } from '../../../lib/journal-2-0'
import { CODE, NY, closeBefore, closedNow, dayFor, lastClosed, load, r2, sessionAt } from './kit.js'

afterEach(() => { vi.useRealTimers() })
const SYMS = ['LIVE', 'THIN', 'EVE', 'DEAD']
const utc = (d) => d.toISOString().replace('.000Z', '+00:00')
const back = (day) => new Date(Date.parse(`${day}T12:00:00Z`) - 864e5).toISOString().slice(0, 10)
const weekday = (day) => { const w = new Date(`${day}T12:00:00Z`).getUTCDay(); return w > 0 && w < 6 }
/** session_day_et of each server */
const filed = (server, day, hm) => {
  const ok = server === 'live' ? weekday : isTradingDay
  if (ok(day) && hm >= '09:30') return day
  do { day = back(day) } while (!ok(day))
  return day
}
const days = (from, to) => { const out = []; for (let d = from; d <= to; d = new Date(Date.parse(`${d}T12:00:00Z`) + 864e5).toISOString().slice(0, 10)) out.push(d); return out }
const ALL = days('2026-12-15', '2027-01-06')
const SCHEDULES = {
  normal: ALL.flatMap((d) => [[d, '02:30'], ...(weekday(d) ? [[d, '10:40']] : [])]),
  nightly: ALL.map((d) => [d, '02:30']),
  evenings: ALL.filter(isTradingDay).map((d) => [d, '16:30']),
  'nightly and at noon of each closed day': ALL.flatMap((d) => [[d, '02:30'], ...(isTradingDay(d) ? [] : [[d, '11:30']])]),
  'nights missed': [['2026-12-16', '02:30'], ['2026-12-19', '02:30'], ['2026-12-22', '02:30'], ['2026-12-24', '17:00'], ['2026-12-26', '12:00'], ['2026-12-30', '02:30'], ['2026-12-31', '17:00'], ['2027-01-02', '12:00'], ['2027-01-05', '02:30']],
  'a day missed before the holiday': [['2026-12-16', '02:30'], ['2026-12-17', '02:30'], ['2026-12-19', '02:30'], ['2026-12-30', '02:30'], ['2027-01-01', '12:00'], ['2027-01-02', '02:30'], ['2027-01-05', '02:30']],
}

it('with broker marks', () => {
  const bad = new Map(), worse = new Map(), apart = new Map()
  let n = 0
  const note = (map, key, eg) => { const x = map.get(key) || { n: 0, eg }; x.n++; map.set(key, x) }
  for (const server of ['live', 'holiday']) {
    const { story, sets } = load(server)
    const gap = (sym, s) => (story.sessions.indexOf(s) % 2 ? 0.05 : -0.03) * (story.closes[sym]['2026-12-18'] / 102)
    const mark = (sym, ms) => {      // the last close at that moment, as the broker has it
      const c = story.closes[sym], s = Object.keys(c).filter((d) => NY(d, d === '2026-12-24' ? '13:00' : '16:00').getTime() <= ms).sort().at(-1)
      return r2(c[s] + gap(sym, s))
    }
    const positions = []
    const put = (sym, name, entryDate, at, price, o = {}) => { for (const side of ['Long', 'Short']) positions.push({ id: `${sym}-${name}-${side}`, name, symbol: sym, side, shares: side === 'Long' ? 10 : 7.5, entryPrice: price, entryDate, source: 'broker', accountId: 'b', at: at.getTime(), S: sessionAt(story.sessions, at.getTime()), ...o }) }
    for (const sym of SYMS) {
      const c = story.closes[sym], k = c['2026-12-18'] / 102
      put(sym, 'old', '2026-12-01T15:00:00+00:00', NY('2026-12-15', '04:30'), 80 * k)
      for (const d of Object.keys(c).filter((x) => x >= '2026-12-17')) {
        put(sym, `noon ${d}`, utc(NY(d, '12:00')), NY(d, '12:00'), r2(c[d] - 2 * k))
        put(sym, `evening ${d}`, utc(NY(d, '18:30')), NY(d, '18:30'), r2(c[d] + 3 * k))
        put(sym, `estimated ${d}`, utc(NY(d, '12:00')), NY(d, '12:00'), r2(c[d] - 2 * k), { entryEstimated: true })
      }
    }
    for (const [plan, syncs] of Object.entries(SCHEDULES)) for (const set of Object.keys(sets)) {
      for (const [stamp, { rows }] of Object.entries(sets[set])) {
        const [day, hm] = stamp.split('T')
        vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NY(day, hm))
        const t = Date.now(), S = sessionAt(story.sessions, t)
        const done = syncs.filter(([d, h]) => NY(d, h).getTime() <= t)
        if (!done.length) continue
        const [ld, lh] = done.at(-1)
        const account = { id: 'b', name: 'B', balanceSource: 'broker', brokerTotalEquity: 50000, brokerCash: 40000, brokerBalanceSyncedAt: NY(ld, lh).toISOString() }
        const prefer = preferBrokerMarks(account, closedNow(), lastClosed())
        if (!prefer) continue
        const book = []
        for (const p of positions) {
          if (p.at > t) continue
          // the row's marks after every reading since it was bought
          let m = {}
          for (const [d, h] of done) {
            const at = NY(d, h).getTime()
            if (at < p.at) continue
            const f = filed(server, d, h), px = mark(p.symbol, at)
            if (m.brokerPrice != null && m.brokerPriceSession !== f) m = { brokerPrice: m.brokerPrice, brokerPricePrev: m.brokerPrice, brokerPrevSession: m.brokerPriceSession }
            m = { ...m, brokerPrice: px, brokerPriceSession: f }
          }
          const q = { ...p, ...m }
          book.push(q)
          const row = rows[p.symbol], c = story.closes[p.symbol], before = closeBefore(c, S), dir = p.side === 'Long' ? p.shares : -p.shares
          const shown = q.brokerPrice ?? row?.price
          if (shown == null) continue
          const ref = p.S === S && !p.entryEstimated ? p.entryPrice : before
          const want = { d: dir * (shown - ref), pct: (shown - before) / before * 100 }
          const got = {}
          for (const code of ['new', 'old', 'mid']) {
            const C = CODE[code], iso = dayFor(code, stamp), prices = row ? { [p.symbol]: row } : {}
            const live = C.calc.brokerLiveSummary(account, [q], [], prices, iso, null, true)
            const h = C.head({ account, live, positions: [q], prices, todayIso: iso, preferBrokerMarks: true })
            const l = C.rows([q], prices, iso, true)[0], g = C.page(q, row, 1e5, iso, true), w = C.share(q, { prices, today: iso, prefer: true })
            got[code] = { line: h.today + (h.after?.dollar || 0), list: l.todayDollar ?? 0, page: g.todayDollar ?? 0, widget: w.day ?? 0, pct: l.changePct }
          }
          n++
          const k = c['2026-12-18'] / 102, tol = 0.12 * k * p.shares
          const proven = !(row?.market_closed && !row.session_close_at)
          const kind = `${p.name.split(' ')[0]}${p.S === S ? ' in S' : ''} | ${p.symbol} | ${!row ? 'no row' : proven ? (row.market_closed ? 'closed row' : row.market_session) : 'unproven row'} | ${q.brokerPricePrev == null ? 'no prior' : 'prior'} | ${plan} | ${server} ${set}`
          for (const f of ['line', 'list', 'page', 'widget', 'pct']) {
            const v = f === 'pct' ? want.pct : want.d, e = (code) => Math.abs((got[code][f] ?? NaN) - v), lim = f === 'pct' ? 0.13 : tol
            const eg = `${stamp} ${p.id} S=${S} marks ${q.brokerPrice}/${q.brokerPriceSession} prior ${q.brokerPricePrev}/${q.brokerPrevSession} row ${row?.price}/${row?.prev_close} want ${r2(v)} new ${r2(got.new[f])} old ${r2(got.old[f])} mid ${r2(got.mid[f])}`
            if (!(e('new') <= lim)) note(bad, `${f} | ${kind}`, eg)
            if (e('new') > e('old') + lim) note(worse, `${f} | ${kind}`, eg)
          }
        }
        const C = CODE.new, iso = dayFor('new', stamp), live = C.calc.brokerLiveSummary(account, book, [], rows, iso, null, true)
        const h = C.head({ account, live, positions: book, prices: rows, todayIso: iso, preferBrokerMarks: true })
        const list = C.rows(book, rows, iso, true).reduce((a, r) => a + (r.todayDollar || 0), 0)
        const wid = C.book({ accounts: [account], positions: book, trades: [], options: [], prices: rows, marks: null, perf: {}, today: iso, sessionClosed: true, lastClosedSessionET: lastClosed() })
        if (Math.abs(h.today - list) > 0.05 || Math.abs(wid.today - list) > 0.05 || h.after) note(apart, `${plan} ${server} ${set}`, `${stamp} line ${h.today} list ${list} widget ${wid.today}`)
      }
    }
  }
  const out = [`checked ${n}`]
  for (const [name, map] of [['WRONG', bad], ['WORSE THAN BEFORE', worse], ['LINE, LIST, WIDGET APART', apart]]) {
    out.push(`== ${name}: ${map.size} kinds`)
    const g = new Map()
    for (const [k, x] of map) { const a = k.split(' | '); const key = a.length > 2 ? [a[0], a[1], a[3], a[4]].join(' | ') : k; const y = g.get(key) || { n: 0, syms: new Set(), plans: new Set(), sets: new Set(), eg: x.eg }; y.n += x.n; y.syms.add(a[2]); y.plans.add(a[5]); y.sets.add(a[6]); g.set(key, y) }
    for (const [k, x] of [...g].sort()) out.push(`${k} x${x.n} [${[...x.syms]}] plans [${[...x.plans].join('; ')}] sets [${[...x.sets].join('; ')}] e.g. ${x.eg}`)
  }
  fs.writeFileSync('src/pages/journal-2-0/zz_today2_figures/report_broker.txt', out.join('\n'))
  console.log('written', out.length, n)
  expect(n).toBeGreaterThan(1000)
}, 190000)
