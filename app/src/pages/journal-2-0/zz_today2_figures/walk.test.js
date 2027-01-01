// Throw-away: every place that says "Today", at every moment of a week and a half, against the answer worked out from the prices.
import fs from 'node:fs'
import { afterEach, it, expect, vi } from 'vitest'
import { CODE, NY, closeBefore, closedNow, dayFor, lastClosed, load, r2, sessionAt } from './kit.js'

afterEach(() => { vi.useRealTimers() })
const SYMS = ['LIVE', 'THIN', 'EVE', 'DEAD']
const utc = (d) => d.toISOString().replace('.000Z', '+00:00')

/** Every position worth having, each with the moment it was opened and the session that moment belongs to. */
function positions(story) {
  const out = []
  const put = (sym, name, entryDate, at, price, o = {}) => {
    for (const side of ['Long', 'Short']) out.push({ id: `${sym}-${name}-${side}`, name, symbol: sym, side, shares: side === 'Long' ? 10 : 7.5, entryPrice: price, entryDate, source: 'broker', accountId: 'b', at: at.getTime(), S: sessionAt(story.sessions, at.getTime()), ...o })
  }
  for (const sym of SYMS) {
    const c = story.closes[sym], k = c['2026-12-18'] / 102
    put(sym, 'old', '2026-12-01T15:00:00+00:00', NY('2026-12-15', '04:30'), 80 * k)
    for (const d of Object.keys(c).filter((x) => x >= '2026-12-17')) {
      put(sym, `noon ${d}`, utc(NY(d, '12:00')), NY(d, '12:00'), r2(c[d] - 2 * k))
      put(sym, `typed ${d}`, `${d}T00:00:00+00:00`, NY(d, '12:00'), r2(c[d] - 2 * k))
      put(sym, `evening ${d}`, utc(NY(d, '18:30')), NY(d, '18:30'), r2(c[d] + 3 * k))
      put(sym, `late ${d}`, utc(NY(d, '19:30')), NY(d, '19:30'), r2(c[d] + 3 * k))
      if (sym === 'LIVE') put(sym, `early ${d}`, utc(NY(d, '08:30')), NY(d, '08:30'), r2(c[d] + 4 * k))
      put(sym, `estimated ${d}`, utc(NY(d, '12:00')), NY(d, '12:00'), r2(c[d] - 2 * k), { entryEstimated: true })
    }
    for (const d of ['2026-12-19', '2026-12-20', '2026-12-25', '2026-12-26', '2027-01-01', '2027-01-02', '2027-01-03']) put(sym, `typed ${d}`, `${d}T00:00:00+00:00`, NY(d, '00:01'), 97 * k)
  }
  return out
}
const account = { id: 'b', name: 'B', balanceSource: 'broker', brokerTotalEquity: 50000, brokerCash: 40000, brokerBalanceSyncedAt: null }

it('a page opened at that moment, no broker marks', () => {
  const bad = new Map(), worse = new Map()
  let n = 0
  const note = (map, key, eg) => { const x = map.get(key) || { n: 0, eg: [] }; x.n++; if (x.eg.length < 2) x.eg.push(eg); map.set(key, x) }
  for (const server of ['live', 'holiday']) {
    const { story, sets } = load(server)
    const all = positions(story)
    for (const [set, moments] of Object.entries(sets)) {
      for (const [stamp, { rows }] of Object.entries(moments)) {
        const [day, hm] = stamp.split('T')
        vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NY(day, hm))
        const t = Date.now(), S = sessionAt(story.sessions, t), inEve = t >= NY(S, '16:00').getTime()
        for (const p of all) {
          if (p.at > t) continue
          const row = rows[p.symbol]
          if (!row) continue
          const c = story.closes[p.symbol], before = closeBefore(c, S), dir = p.side === 'Long' ? p.shares : -p.shares
          const ref = p.S === S && !p.entryEstimated ? p.entryPrice : before
          const proven = !(row.market_closed && !row.session_close_at)
          // what the row's own price makes of the day, and the part after the close
          const last = row.ext_session ? row.ext_price : row.price
          const want = { total: dir * (last - ref), list: dir * (row.price - ref), pct: (row.price - before) / before * 100, today: inEve ? dir * ((c[S] ?? before) - ref) : dir * (last - ref) }
          const got = {}
          for (const code of ['new', 'old', 'mid']) {
            const C = CODE[code], iso = dayFor(code, stamp), prices = { [p.symbol]: row }
            const live = C.calc.brokerLiveSummary(account, [p], [], prices, iso, null, false)
            const h = C.head({ account, live, positions: [p], prices, todayIso: iso, preferBrokerMarks: false })
            const l = C.rows([p], prices, iso, false)[0], m = C.page(p, row, 1e5, iso, false), w = C.share(p, { prices, today: iso })
            got[code] = { total: h.today + (h.after?.dollar || 0), today: h.today, list: l.todayDollar, page: m.todayDollar, widget: w.day, pct: l.changePct, wpct: w.chg, pagePct: m.todayPct == null ? null : m.todayPct * 100, word: h.word }
          }
          n++
          const wants = { total: want.total, today: want.today, list: want.list, page: want.list, widget: want.list, pct: want.pct, wpct: want.pct }
          const when = `${stamp}`
          for (const [k, v] of Object.entries(wants)) {
            const e = (code) => Math.abs((got[code][k] ?? NaN) - v)
            const kind = p.name.split(' ')[0] + (p.name.includes(' ') ? (p.name.split(' ')[1] === S ? ' in S' : p.S === S ? ' counts to S' : p.name.split(' ')[1] > S ? ' after S' : ' before S') : '')
            const tag = `${proven ? '' : 'UNPROVEN '}${row.market_closed ? 'closed-row' : row.market_session}`
            if (!(e('new') < 0.011 * Math.max(1, p.shares))) note(bad, `${k} | ${kind} | ${p.symbol} | ${tag} | ${server} ${set}`, `${when} ${p.id} S=${S} want ${r2(v)} new ${r2(got.new[k])} old ${r2(got.old[k])} mid ${r2(got.mid[k])}`)
            if (e('new') > e('old') + 0.01 || (Number.isNaN(e('new')) && !Number.isNaN(e('old')))) note(worse, `${k} | ${kind} | ${p.symbol} | ${tag} | ${server} ${set}`, `${when} ${p.id} S=${S} want ${r2(v)} new ${r2(got.new[k])} old ${r2(got.old[k])} mid ${r2(got.mid[k])}`)
          }
        }
      }
    }
  }
  const out = [`checked ${n}`]
  for (const [name, map] of [['WRONG', bad], ['WORSE THAN BEFORE', worse]]) {
    out.push(`== ${name}: ${map.size} kinds`)
    // one line a (figure, kind of position, kind of row), whatever the stock and the set
    const g = new Map()
    for (const [k, x] of map) { const [fig, kind, sym, tag, set] = k.split(' | '); const key = `${fig} | ${kind} | ${tag}`; const y = g.get(key) || { n: 0, syms: new Set(), sets: new Set(), eg: x.eg[0] }; y.n += x.n; y.syms.add(sym); y.sets.add(set); g.set(key, y) }
    for (const [k, x] of [...g].sort()) out.push(`${k} x${x.n} [${[...x.syms]}] sets ${x.sets.size} e.g. ${x.eg}`)
  }
  fs.writeFileSync('src/pages/journal-2-0/zz_today2_figures/report_walk.txt', out.join('\n'))
  console.log('written', out.length)
  expect(n).toBeGreaterThan(1000)
})
