// Throw-away: a page left open from Wednesday evening on, its rows through the real price store, against the sum of its own rows.
import fs from 'node:fs'
import { afterEach, beforeEach, it, expect, vi } from 'vitest'
import { __resetForTest, getSnapshot, pollNow, registerTickers } from '../../../hooks/livePriceStore'
import { mergeLiveQuote } from '../../../lib/liveQuoteMerge'
import { CODE, NY, closeBefore, dayFor, load, r2, sessionAt } from './kit.js'

beforeEach(() => { __resetForTest() })
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })
const account = { id: 'b', name: 'B', balanceSource: 'broker', brokerTotalEquity: 50000, brokerCash: 40000, brokerBalanceSyncedAt: null }
const tick = () => new Promise((r) => setTimeout(r, 0))
const ORDERS = [['LIVE', 'THIN', 'EVE', 'DEAD'], ['THIN', 'LIVE', 'EVE', 'DEAD'], ['EVE', 'LIVE', 'THIN'], ['DEAD', 'LIVE'], ['LIVE', 'DEAD'], ['THIN'], ['EVE', 'LIVE']]

it('a page left open', async () => {
  const lines = [], seen = new Map()
  const note = (key, eg) => { const x = seen.get(key) || { n: 0, eg }; x.n++; seen.set(key, x) }
  for (const server of ['live', 'holiday']) for (const set of ['stand_maps', 'zero_maps']) {
    const { story, sets } = load(server)
    const moments = sets[set]
    let rows = {}
    __resetForTest()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, headers: new Headers(), json: async () => JSON.parse(JSON.stringify(rows)) })))
    let off = null
    for (const stamp of Object.keys(moments).filter((s) => s >= '2026-12-30T18:00')) {
      const [day, hm] = stamp.split('T')
      vi.setSystemTime(NY(day, hm))
      rows = { ...moments[stamp].rows }; delete rows.solo
      if (!off) off = registerTickers(['LIVE', 'THIN', 'EVE', 'DEAD'])
      pollNow(); await tick(); await tick(); await tick(); pollNow(); await tick(); await tick()
      const kept = getSnapshot(), t = Date.now(), S = sessionAt(story.sessions, t)
      for (const streamed of [false, true]) for (const order of ORDERS) {
        const merge = (from) => Object.fromEntries(order.map((s) => [s, mergeLiveQuote(from[s], streamed ? { price: moments[stamp].last[s][0], updated_at: moments[stamp].last[s][1] } : undefined)]).filter(([, r]) => r))
        const prices = merge(kept), fresh = merge(rows)
        const positions = order.map((s) => ({ id: s, symbol: s, side: 'Long', shares: 10, entryPrice: 20, entryDate: '2026-12-01T15:00:00+00:00', source: 'broker', accountId: 'b' }))
        const of = (code, px) => {
          const C = CODE[code], iso = dayFor(code, stamp)
          const live = C.calc.brokerLiveSummary(account, positions, [], px, iso, null, false)
          const h = C.head({ account, live, positions, prices: px, todayIso: iso, preferBrokerMarks: false })
          const list = C.rows(positions, px, iso, false).reduce((a, r) => a + (r.todayDollar || 0), 0)
          const book = C.book({ accounts: [account], positions, trades: [], options: [], prices: px, marks: null, perf: {}, today: iso, sessionClosed: false, lastClosedSessionET: null })
          return { today: r2(h.today), after: h.after ? r2(h.after.dollar) : null, word: h.word, list: r2(list), widget: r2(book.today) }
        }
        const a = of('new', prices), f = of('new', fresh), o = of('old', prices)
        const fits = Math.abs(a.today - a.list) < 0.02 || Math.abs(a.today + (a.after || 0) - a.list) < 0.02
        const phase = hm < '04:00' ? 'night' : hm < '09:30' ? '4:00-9:30' : hm < '16:00' ? '9:30-16:00' : hm < '20:00' ? '16:00-20:00' : 'late'
        const kind = S === day ? 'session' : 'closed'
        if (!fits) note(`LINE != ROWS | ${kind} ${phase} | ${order.join(',')} | stream ${streamed} | ${server} ${set}`, `${stamp} S=${S} line ${a.word} ${a.today} after ${a.after} rows ${a.list} widget ${a.widget} | fresh page ${f.word} ${f.today} after ${f.after} rows ${f.list} | old code ${o.word} ${o.today} after ${o.after} rows ${o.list}`)
        else if (a.today !== f.today || a.after !== f.after || a.word !== f.word) note(`OPEN != FRESH | ${kind} ${phase} | ${order.join(',')} | stream ${streamed} | ${server} ${set}`, `${stamp} S=${S} line ${a.word} ${a.today} after ${a.after} rows ${a.list} | fresh page ${f.word} ${f.today} after ${f.after} rows ${f.list} | old code ${o.word} ${o.today} after ${o.after} rows ${o.list}`)
        if (Math.abs(a.list - a.widget) > 0.02) note(`WIDGET != ROWS | ${kind} ${phase}`, `${stamp} ${order} ${a.list} ${a.widget}`)
      }
    }
    off?.()
  }
  for (const [k, x] of seen) lines.push(`${k} x${x.n}  ${x.eg}`)
  fs.writeFileSync('src/pages/journal-2-0/zz_today2_figures/report_open.txt', lines.join('\n'))
  console.log('written', lines.length)
  expect(lines.length).toBeGreaterThan(-1)
}, 180000)
