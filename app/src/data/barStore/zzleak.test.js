// REVIEW SCRATCH (never merged): K1 through the store, with the page's real pool: the pointer rests on the row that is also the next row
// ahead, right after a switch; then the member only watches. How many connections does the page hold a minute later?
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { __resetLiveSoonForTests } from './liveSoonSwitch'
import * as pool from '../../lib/barsStreamManager'
import * as fixedPool from '../../lib/zzfix_barsStreamManager'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { Stream, boot, name, at } from './zzpress.shared'
vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))
let db
beforeAll(() => { db = installFakeIndexedDB() })
beforeEach(() => {
  db._clear(); vi.useFakeTimers()
  localStorage.setItem('barspack.version', 'test'); localStorage.removeItem('uct.liveSoon'); __resetLiveSoonForTests()
  vi.stubGlobal('requestAnimationFrame', (cb) => setTimeout(() => cb(0), 16)); vi.stubGlobal('cancelAnimationFrame', (id) => clearTimeout(id))
  Stream.lagOf = null; Stream.all = []; Stream.rtt = 150; Stream.first = 'newest'; Stream.am = 700; globalThis.EventSource = Stream
  pool._resetForTests(); fixedPool._resetForTests()
})
afterEach(() => { pool._resetForTests(); fixedPool._resetForTests(); vi.unstubAllGlobals(); vi.useRealTimers(); localStorage.removeItem('barspack.version'); __resetLiveSoonForTests() })
const what = () => Stream.open().map((e) => new URL(e.url, 'http://x').searchParams).map((p) => `${p.get('bars') || ''}|${p.get('ahead') || ''}`)
async function page(p, { hoverAfter }) {
  vi.setSystemTime(at(10, 3, 10))
  const w = boot({ pool: p, createBarStore, createPrefetch })
  const [A, B, NEXT] = [name(), name(), name()], tf = '5', S = { session: w.session }
  w.pf.prefetchBars([A, B, NEXT], tf, { urgent: true }); await w.run(400, 40)
  let off = w.store.subscribe(w.key(A, tf), () => {}, S); await w.run(3000, 40)
  // the switch A -> B; its next row goes ahead (createNeighborHold `live`: watchLive); the pointer comes to rest on that row
  const b = w.store.subscribe(w.key(B, tf), () => {}, S); off(); off = b
  const un = w.store.watchLive(w.key(NEXT, tf), S)
  await w.run(hoverAfter, 40)
  w.pf.tailAhead(NEXT, tf, { lane: 'hover', priority: 'urgent' })
  await w.run(60_000, 40)                                       // ...and only watches the chart
  const after = what()
  un?.(); off(); w.store.dispose?.()
  return { B, NEXT, after }
}
describe('K1 through the store', () => {
  for (const hoverAfter of [50, 150, 300]) {
    it(`the pointer rests on the next row ${hoverAfter} ms after the switch, then a minute of watching: one connection`, async () => {
      const g = await page(pool, { hoverAfter })
      expect(g.after.length, JSON.stringify(g.after)).toBe(1)
    })
  }
  it('control: the pointer comes 2 s after the switch', async () => { expect((await page(pool, { hoverAfter: 2000 })).after.length).toBe(1) })
  it('with the fix', async () => { for (const hoverAfter of [50, 150, 300]) { Stream.all = []; fixedPool._resetForTests(); expect((await page(fixedPool, { hoverAfter })).after.length).toBe(1) } })
})
