// Throw-away: the walk of walk.test.js on ONE page that stays open from December 18 to January 6, with and without the price stream.
import fs from 'node:fs'
import { afterEach, beforeEach, it, expect, vi } from 'vitest'
import { __resetForTest, getSnapshot, pollNow, registerTickers } from '../../../hooks/livePriceStore'
import { mergeLiveQuote } from '../../../lib/liveQuoteMerge'
import { CODE, NY, closeBefore, dayFor, load, r2, sessionAt } from './kit.js'

beforeEach(() => { __resetForTest() })
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })
const SYMS = ['LIVE', 'THIN', 'EVE', 'DEAD']
const utc = (d) => d.toISOString().replace('.000Z', '+00:00')
const tick = () => new Promise((r) => setTimeout(r, 0))
const account = { id: 'b', name: 'B', balanceSource: 'broker', brokerTotalEquity: 50000, brokerCash: 40000, brokerBalanceSyncedAt: null }

function positions(story) {
  const out = []
  const put = (sym, name, entryDate, at, price, o = {}) => { for (const side of ['Long', 'Short']) out.push({ id: `${sym}-${name}-${side}`, name, symbol: sym, side, shares: side === 'Long' ? 10 : 7.5, entryPrice: price, entryDate, source: 'broker', accountId: 'b', at: at.getTime(), S: sessionAt(story.sessions, at.getTime()), ...o }) }
  for (const sym of SYMS) {
    const c = story.closes[sym], k = c['2026-12-18'] / 102
    put(sym, 'old', '2026-12-01T15:00:00+00:00', NY('2026-12-15', '04:30'), 80 * k)
    for (const d of Object.keys(c).filter((x) => x >= '2026-12-17')) {
      put(sym, `noon ${d}`, utc(NY(d, '12:00')), NY(d, '12:00'), r2(c[d] - 2 * k))
      put(sym, `evening ${d}`, utc(NY(d, '18:30')), NY(d, '18:30'), r2(c[d] + 3 * k))
    }
  }
  return out
}

it('one page, two weeks', async () => {
  const bad = new Map(), worse = new Map()
  let n = 0
  const note = (map, key, eg) => { const x = map.get(key) || { n: 0, eg }; x.n++; map.set(key, x) }
  for (const server of ['live', 'holiday']) for (const set of ['stand_maps', 'zero_maps']) {
    const { story, sets } = load(server)
    const all = positions(story), moments = sets[set]
    let rows = {}
    __resetForTest()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, headers: new Headers(), json: async () => JSON.parse(JSON.stringify(rows)) })))
    let off = null
    for (const stamp of Object.keys(moments)) {
      const [day, hm] = stamp.split('T')
      vi.setSystemTime(NY(day, hm))
      rows = Object.fromEntries(Object.entries(moments[stamp].rows).filter(([s]) => SYMS.includes(s)))
      if (!off) off = registerTickers(SYMS)
      pollNow(); await tick(); await tick(); pollNow(); await tick(); await tick()
      const kept = getSnapshot(), t = Date.now(), S = sessionAt(story.sessions, t)
      for (const streamed of [false, true]) for (const p of all) {
        if (p.at > t || !kept[p.symbol]) continue
        const last = moments[stamp].last[p.symbol]
        const row = mergeLiveQuote(kept[p.symbol], streamed ? { price: last[0], updated_at: last[1] } : undefined)
        const c = story.closes[p.symbol], before = closeBefore(c, S), dir = p.side === 'Long' ? p.shares : -p.shares
        const ref = p.S === S ? p.entryPrice : before
        const want = { d: dir * (row.price - ref), pct: (row.price - before) / before * 100 }
        const got = {}
        for (const code of ['new', 'old', 'mid']) {
          const C = CODE[code], iso = dayFor(code, stamp), prices = { [p.symbol]: row }
          const l = C.rows([p], prices, iso, false)[0], g = C.page(p, row, 1e5, iso, false), w = C.share(p, { prices, today: iso })
          got[code] = { list: l.todayDollar, page: g.todayDollar, widget: w.day, pct: l.changePct, wpct: w.chg }
        }
        n++
        const fresh = rows[p.symbol] ? 'answered' : 'left out'
        const proven = !(row.market_closed && !row.session_close_at)
        for (const f of ['list', 'page', 'widget', 'pct', 'wpct']) {
          const v = f.endsWith('pct') ? want.pct : want.d, e = (code) => Math.abs((got[code][f] ?? NaN) - v), lim = f.endsWith('pct') ? 0.02 : 0.011 * Math.max(1, p.shares)
          const key = `${f} | ${p.name.split(' ')[0]}${p.S === S ? ' in S' : ''} | ${proven ? '' : 'UNPROVEN '}${row.market_closed ? 'closed-row' : row.market_session} ext ${row.ext_session} ${fresh} | stream ${streamed}`
          const eg = `${server} ${set} ${stamp} ${p.id} S=${S} row ${row.price}/${row.prev_close}/${row.day_close} want ${r2(v)} new ${r2(got.new[f])} old ${r2(got.old[f])} mid ${r2(got.mid[f])}`
          if (!(e('new') <= lim)) note(bad, key, eg)
          if (e('new') > e('old') + lim || (Number.isNaN(e('new')) && !Number.isNaN(e('old')))) note(worse, key, eg)
        }
      }
    }
    off?.()
  }
  const out = [`checked ${n}`]
  for (const [name, map] of [['WRONG', bad], ['WORSE THAN BEFORE', worse]]) { out.push(`== ${name}: ${map.size} kinds`); for (const [k, x] of [...map].sort()) out.push(`${k} x${x.n} e.g. ${x.eg}`) }
  fs.writeFileSync('src/pages/journal-2-0/zz_today2_figures/report_walkopen.txt', out.join('\n'))
  console.log('written', out.length, n)
  expect(n).toBeGreaterThan(1000)
}, 190000)
