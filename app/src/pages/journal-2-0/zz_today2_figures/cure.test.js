// Throw-away: do the cures I suggest hold? The page left open from Dec 17 on, and fills of the late evening.
import { afterEach, beforeEach, it, expect, vi } from 'vitest'
import { __resetForTest, getSnapshot, pollNow, registerTickers } from '../../../hooks/livePriceStore'
import { mergeLiveQuote } from '../../../lib/liveQuoteMerge'
import * as fixC from './fixIndex.js'
import * as fixR from './fixHoldingsRows.js'
import * as fixD from './fixPositionDetail.js'
import * as fixH from './fixAccountHeadline.js'
import * as fixP from './fixPortfolioModel.js'
import { CODE, NY, closeBefore, dayFor, load, r2, sessionAt } from './kit.js'

CODE.fix = { calc: fixC, rows: fixR.buildEquityRows, page: fixD.yourPositionModel, head: fixH.accountHeadline, share: fixP.shareRow, book: fixP.buildBook }
beforeEach(() => { __resetForTest() })
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })
const account = { id: 'b', name: 'B', balanceSource: 'broker', brokerTotalEquity: 50000, brokerCash: 40000, brokerBalanceSyncedAt: null }
const tick = () => new Promise((r) => setTimeout(r, 0))
const ORDERS = [['LIVE', 'THIN', 'EVE', 'DEAD'], ['THIN', 'LIVE', 'EVE', 'DEAD'], ['EVE', 'LIVE', 'THIN'], ['DEAD', 'LIVE'], ['LIVE', 'DEAD'], ['THIN'], ['EVE', 'LIVE'], ['DEAD', 'EVE', 'THIN', 'LIVE']]

it('the line against its rows, on a page left open', async () => {
  const count = {}, eg = {}
  for (const server of ['live', 'holiday']) for (const set of ['stand_maps', 'zero_maps']) {
    const { sets } = load(server)
    const moments = sets[set]
    let rows = {}
    __resetForTest()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, headers: new Headers(), json: async () => JSON.parse(JSON.stringify(rows)) })))
    let off = null
    for (const stamp of Object.keys(moments)) {
      const [day, hm] = stamp.split('T')
      vi.setSystemTime(NY(day, hm))
      rows = { ...moments[stamp].rows }; delete rows.solo
      if (!off) off = registerTickers(['LIVE', 'THIN', 'EVE', 'DEAD'])
      pollNow(); await tick(); await tick(); pollNow(); await tick(); await tick()
      const kept = getSnapshot()
      for (const streamed of [false, true]) for (const order of ORDERS) {
        const prices = Object.fromEntries(order.map((s) => [s, mergeLiveQuote(kept[s], streamed ? { price: moments[stamp].last[s][0], updated_at: moments[stamp].last[s][1] } : undefined)]).filter(([, r]) => r))
        const positions = order.map((s, i) => ({ id: s, symbol: s, side: i % 2 ? 'Short' : 'Long', shares: 10 - i, entryPrice: 20, entryDate: '2026-12-01T15:00:00+00:00', source: 'broker', accountId: 'b' }))
        for (const code of ['new', 'old', 'fix']) {
          const C = CODE[code], iso = dayFor(code, stamp)
          const live = C.calc.brokerLiveSummary(account, positions, [], prices, iso, null, false)
          const h = C.head({ account, live, positions, prices, todayIso: iso, preferBrokerMarks: false })
          const list = C.rows(positions, prices, iso, false).reduce((a, r) => a + (r.todayDollar || 0), 0)
          const sums = Math.abs(h.today - list) < 0.02 || Math.abs(h.today + (h.after?.dollar || 0) - list) < 0.02
          const wrongWord = hm >= '04:00' && hm < '16:00' && h.after != null && dayFor('new', stamp) === day
          const c = count[code] ||= { n: 0, apart: 0, afterHoursByDay: 0 }
          c.n++
          if (!sums) { c.apart++; eg[code] ||= `${stamp} ${order} ${h.word} ${r2(h.today)} after ${r2(h.after?.dollar)} rows ${r2(list)}` }
          if (wrongWord) c.afterHoursByDay++
        }
      }
    }
    off?.()
  }
  console.log(JSON.stringify(count), JSON.stringify(eg, null, 1))
  expect(count.fix.apart).toBe(0)
}, 190000)

it('fills of the late evening: the next session counts from the close before, or from the fill for the overnight session', () => {
  const out = []
  const { story, sets } = load('live')
  vi.useFakeTimers({ toFake: ['Date'] })
  for (const [name, entryDate] of [['18:30', '2026-12-30T23:30:00+00:00'], ['19:30', '2026-12-31T00:30:00+00:00'], ['20:30, overnight', '2026-12-31T01:30:00+00:00'], ['2:00, overnight', '2026-12-31T07:00:00+00:00'], ['typed Dec 30', '2026-12-30T00:00:00+00:00'], ['typed Dec 31', '2026-12-31T00:00:00+00:00']]) {
    const p = [{ id: 'p', symbol: 'LIVE', side: 'Long', shares: 10, entryPrice: 98, entryDate, source: 'broker', accountId: 'b' }]
    const line = [`bought ${name}`]
    for (const stamp of ['2026-12-31T03:59', '2026-12-31T12:00', '2026-12-31T20:01', '2027-01-02T12:00', '2027-01-04T08:00']) {
      if (Date.parse(entryDate) > NY(...stamp.split('T')).getTime()) continue
      vi.setSystemTime(NY(...stamp.split('T')))
      line.push(`${stamp.slice(5)} ${['new', 'old', 'fix'].map((code) => r2(CODE[code].rows(p, sets.zero_maps[stamp].rows, dayFor(code, stamp), false)[0].todayDollar)).join('/')}`)
    }
    out.push(line.join('  '))
  }
  console.log('now / before the change / with the cure\n' + out.join('\n'))
  expect(out.length).toBe(6)
})
