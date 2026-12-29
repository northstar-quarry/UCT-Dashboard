// REVIEW SCRATCH (never merged): `uct.press.vouch` (heldVouch.js) together with a chart asked for early (liveAhead / tailAhead)
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { createHeldVouch } from './heldVouch'
import { keyOf, parseKey } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { et, steady, answerOf, wordOf } from './testing/quietMarket'
import { memClear } from '../../utils/barsMemCache'
import { setViewShowExtended } from '../../utils/viewSession'
import { _resetExtHours } from '../deviceStore/extHours'
import { __resetChartSpeedForTests } from '../../lib/chartSpeed'
import { LIVE_SOON_KEY, __resetLiveSoonForTests } from './liveSoonSwitch'
vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const THU = '2026-11-19', FRI = '2026-11-20'
const session = (iso) => steady(et(iso, 9, 30), et(iso, 15, 59))
let db
beforeAll(() => { db = installFakeIndexedDB() })
beforeEach(() => { memClear(); db._clear(); vi.useFakeTimers(); localStorage.removeItem(LIVE_SOON_KEY); __resetLiveSoonForTests() })
afterEach(() => { vi.useRealTimers(); _resetExtHours(); setViewShowExtended(false); __resetChartSpeedForTests(); __resetLiveSoonForTests() })
const report = {}
/**
 * QQ traded every minute until 10:21 and not since; a warm's answer of 10:46:40 proves it (1m). At 10:46:42 the pointer rests on the row (or
 * its name is typed); at 10:46:43 QQ trades again and the stream says so; at 10:46:45 the press. What does it show?
 */
async function run(mode, { early = true, rtt = 80 } = {}) {
  vi.setSystemTime(et(FRI, 9, 0) * 1000)
  _resetExtHours({ on: false, account: false }); setViewShowExtended(false)
  const trades = { QQ: [...session(THU), ...steady(et(FRI, 9, 30), et(FRI, 10, 21))], AA: [...session(THU), ...steady(et(FRI, 9, 30), et(FRI, 15, 59))] }
  const asks = []
  const request = async (url, o = {}) => {
    const u = String(url)
    asks.push({ u, at: Date.now() })
    await new Promise((r) => setTimeout(r, rtt))
    if (o.signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' })
    const sym = /\/api\/bars\/([A-Z]+)/.exec(u)?.[1]
    return answerOf(sym, trades[sym], '1', Math.floor(Date.now() / 1000), {})
  }
  const stream = fakeStream(), plain = stream.subscribe
  stream.subscribe = (sym, tf, cbs) => { const off = plain(sym, tf, cbs); return Object.assign(() => off(), { opened: () => {} }) }
  const s = createBarStore({ request, stream, pushEnabled: () => true, candle: fakeCandle(), prices: fakePrices(), history: null,
    io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn() })
  const device = { tails: async (syms, slot) => syms.map((x) => wordOf(trades[x], slot, 0)) }
  const pf = createPrefetch({ store: s, tickerMeta: () => {}, extended: () => false, visible: () => true, deviceSource: () => device,
    heldVouch: (deps) => (mode ? createHeldVouch({ ...deps, mode, makeChannel: () => null }) : null) })
  const go = async (to) => { await vi.advanceTimersByTimeAsync(Math.max(0, to * 1000 - Date.now())) }
  const key = keyOf({ sym: 'QQ', tf: '1', session: 'rth' })
  const T = (ss) => et(FRI, 10, 46, ss)
  await go(T(40)); pf.prefetch([key], { priority: 'urgent' }); await vi.advanceTimersByTimeAsync(rtt + 50)
  expect(s.peek(key)?.restSeen).toBe(true)
  await go(T(42))
  const before = asks.length
  if (early) pf.tailAhead('QQ', '1', { lane: 'hover', priority: 'urgent', showExtended: false })
  await go(T(43))
  const tailAsked = asks.length - before
  stream.emit('QQ', '1', { sym: 'QQ', tf: '1', rev: Date.now(), final: false, t_s: T(0), bar: { t: T(0) * 1000, o: 12, h: 12, l: 12, c: 12, v: 100 } })
  trades.QQ.push([T(43), 12])
  await go(T(45))
  const dev = () => s.peek(key)?.developing?.t ?? null
  const atPress = { shows: pf.peekDisplayable('QQ', '1', { showExtended: false }), running: dev() === T(0) }
  const p0 = Date.now()
  let painted = null, runningAfter = dev() === T(0) ? 0 : null, off = null
  pf.prepareForDisplay('QQ', '1', { showExtended: false }).then(() => { painted ??= { after: Date.now() - p0, running: dev() === T(0) } })
  for (let i = 0; i < 200; i++) {
    await vi.advanceTimersByTimeAsync(10)
    if (painted && !off) off = s.subscribe(key, () => {}, { session: 'rth' })
    if (runningAfter == null && dev() === T(0)) runningAfter = Date.now() - p0
  }
  off?.(); s.dispose?.()
  return { tailAsked, atPress, painted, runningAfter }
}
const save = () => { fs.mkdirSync('../remote-out', { recursive: true }); fs.writeFileSync('../remote-out/vouch.json', JSON.stringify(report, null, 1)) }
describe('V a quiet name whose chart is asked for early, that trades again just before the press', () => {
  for (const [n, mode, o] of [['vouch off', null, {}], ['vouch server', 'server', {}], ['vouch server, a slow answer (900 ms)', 'server', { rtt: 900 }], ['vouch off, not asked early (as before this release)', null, { early: false }], ['vouch server, not asked early', 'server', { early: false }]]) {
    it(n, async () => {
      const g = report[n] = await run(mode, o); save()
      expect(parseKey('b1:QQ:1') === undefined).toBe(false)
      if (o.early !== false) expect({ tail: g.tailAsked, running: g.painted?.running }, JSON.stringify(g)).toEqual({ tail: 1, running: true })
    })
  }
})
