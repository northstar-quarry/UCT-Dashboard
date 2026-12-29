// REVIEW SCRATCH (never merged): a chart ON SCREEN whose name an early ask still holds, when its feed is fitted to another session
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream } from './testing/fakeFeeds'
import { V } from './zzv'
import { before, after } from './zzreal.shared'
import { boot, faults, name, at, tick, CLOSED, forming } from './zzpress.shared'
vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))
let db
beforeAll(() => { db = installFakeIndexedDB() })
beforeEach(() => before(db))
afterEach(after)
const NOW = at(10, 4, 30), CUR = Math.floor(NOW / 60000) * 60
async function copy() {
  const sym = name(), stream = fakeStream()
  vi.setSystemTime(at(10, 3, 40))
  const w = boot({ ...V.head, pool: stream }), key = w.key(sym, '1')
  w.pf.prefetchBars([sym], '1', { urgent: true }); await w.run(200, 0)
  expect(w.store.peek(key)?.restSeen).toBe(true)
  vi.setSystemTime(NOW); await tick(0)
  let rev = 0
  const send = (t, bar, final = false) => stream.emit(sym, '1', { sym, tf: '1', rev: rev = Math.max(rev + 1, Date.now()), final, t_s: t, bar: { t: t * 1000, ...bar, ...(final ? { final: true } : {}) } })
  const newest = () => { const s = w.store.peek(key); return s.developing?.t ?? s.bars.at(-1).t }
  const answer = async () => { for (const c of w.server.open()) c.respond(); await w.server.flush(); await tick(0) }
  const breaks = () => { for (const s of stream.subsOf(`${sym}:1`)) s.onReconnect?.(null) }
  return { ...w, stream, sym, key, send, newest, answer, breaks }
}
describe('on screen everything lands at once, as it always did', () => {
  for (const told of [false, true]) {
    it(`T1 the Extended hours press, then a break across a roll${told ? ', its name told in the last 5 s' : ' (control)'}`, async () => {
      const w = await copy()
      const off = w.store.subscribe(w.key, () => {}, { session: 'rth' })
      await tick(10); await w.answer()
      if (told) w.store.watchEarly(w.key)
      w.send(CUR, { ...forming(), c: 10.3 })
      off.retune({ session: 'eth' })
      w.breaks()
      vi.setSystemTime(at(10, 5, 1)); await tick(0)
      w.send(CUR + 60, { ...forming(), c: 10.31 })
      expect(w.newest(), 'the running candle is on the chart').toBe(CUR + 60)
      off(); w.store.dispose?.()
    })
    it(`T2 two charts of one name, the extended one closes, then a break across a roll${told ? ', its name told in the last 5 s' : ' (control)'}`, async () => {
      const w = await copy()
      const off = w.store.subscribe(w.key, () => {}, { session: 'rth' }), off2 = w.store.subscribe(w.key, () => {}, { session: 'eth' })
      await tick(10); await w.answer()
      if (told) w.store.watchEarly(w.key)
      w.send(CUR, { ...forming(), c: 10.3 })
      off2()
      w.breaks()
      vi.setSystemTime(at(10, 5, 1)); await tick(0)
      w.send(CUR + 60, { ...forming(), c: 10.31 })
      expect(w.newest(), 'the running candle is on the chart').toBe(CUR + 60)
      off(); w.store.dispose?.()
    })
  }
})
describe('a chart that opened on a row ahead, left while its name is told, and comes back', () => {
  for (const told of [false, true]) {
    it(`T3 its answer brings the running candle at once${told ? '' : ' (control)'}`, async () => {
      const w = await copy()
      w.stream.st.live.set(`${w.sym}:1`, at(10, 3, 30))
      const row = w.store.watchLive(w.key)
      w.send(CUR - 60, CLOSED, true); w.send(CUR, { ...forming(), c: 10.17 })
      const off = w.store.subscribe(w.key, () => {}); await tick(10); await w.answer()
      if (told) w.store.watchEarly(w.key)
      off()
      w.breaks()
      vi.setSystemTime(at(10, 5, 1)); await tick(0)
      w.send(CUR + 60, { ...forming(), c: 10.18 })
      const back = w.store.subscribe(w.key, () => {})
      w.send(CUR + 60, { ...forming(), c: 10.19 })
      expect(w.newest(), 'behind its own answer').toBe(CUR)
      await tick(10); await w.answer()
      expect(w.newest()).toBe(CUR + 60)
      expect(faults(w, w.key, '1')).toMatchObject({ missing: [], wrong: [], lacks: [] })
      const dev = w.store.peek(w.key).developing
      expect([dev.src, dev.c], 'what the stream sent is there, not only the answer').toEqual(['push', 10.19])
      back(); row?.(); w.store.dispose?.()
    })
  }
})
