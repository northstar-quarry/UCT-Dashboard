// REVIEW SCRATCH (never merged): what the likeliest name costs in the letter's own task (its synchronous part), four linked charts,
// with the page's real pool; and what `opened()` / the hover add to a press's task. Real clock, everything else faked.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { __resetLiveSoonForTests } from './liveSoonSwitch'
import * as pool from '../../lib/barsStreamManager'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { Stream, boot, name, at, tick } from './zzpress.shared'
vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))
const real = performance.now
const perf = performance
const now = () => real.call(perf)
let db
beforeAll(() => { db = installFakeIndexedDB() })
beforeEach(() => {
  db._clear(); vi.useFakeTimers()
  localStorage.setItem('barspack.version', 'test'); localStorage.removeItem('uct.liveSoon'); __resetLiveSoonForTests()
  vi.stubGlobal('requestAnimationFrame', (cb) => setTimeout(() => cb(0), 16)); vi.stubGlobal('cancelAnimationFrame', (id) => clearTimeout(id))
  Stream.lagOf = null; Stream.all = []; globalThis.EventSource = Stream; pool._resetForTests()
})
afterEach(() => { pool._resetForTests(); vi.unstubAllGlobals(); vi.useRealTimers(); localStorage.removeItem('barspack.version'); __resetLiveSoonForTests() })
const stat = (a) => { const s = [...a].sort((x, y) => x - y); const q = (p) => +s[Math.min(s.length - 1, Math.floor(s.length * p))].toFixed(3); return { n: s.length, p50: q(0.5), p95: q(0.95), max: q(1) } }
describe('cost in the key\'s own task', () => {
  it('the likeliest name on four linked charts', async () => {
    vi.setSystemTime(at(10, 3, 20))
    const w = boot({ pool, createBarStore, createPrefetch })
    const TFS = ['1', '5', '15', '60']
    const names = Array.from({ length: 60 }, () => name())
    for (const tf of TFS) w.store.subscribe(w.key('SPY', tf), () => {}, { session: w.session })
    await w.run(500, 20)
    for (const tf of TFS) { w.pf.prefetchBars(names, tf, { urgent: true }) }
    await w.run(3000, 20)
    const guess = [], typed = [], opened = [], made = []
    for (let i = 0; i < names.length; i++) {
      vi.setSystemTime(Date.now() + 61_000)                    // (every copy is behind the clock again)
      const es = Stream.all.length
      let t = now(); for (const tf of TFS) w.pf.tailAhead(names[i], tf, { showExtended: false, lane: 'guess' }); guess.push(now() - t)
      made.push(Stream.all.length - es)
      await w.run(100, 20)
      t = now(); for (const tf of TFS) w.pf.tailAhead(names[i], tf, { showExtended: false, lane: 'typed' }); typed.push(now() - t)
      await w.run(100, 20)
      t = now(); const offs = TFS.map((tf) => w.store.subscribe(w.key(names[i], tf), () => {}, { session: w.session })); opened.push(now() - t)
      await w.run(600, 20)
      offs.forEach((f) => f())
    }
    const out = { guess: stat(guess), typed: stat(typed), opened: stat(opened), connectionsMadeInTheKeysTask: Math.max(...made) }
    fs.mkdirSync('../remote-out', { recursive: true }); fs.writeFileSync('../remote-out/cost.json', JSON.stringify(out, null, 1))
    w.store.dispose?.()
    expect(out.guess.n).toBe(60)
  }, 300_000)
})
