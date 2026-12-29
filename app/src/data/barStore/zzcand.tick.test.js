// REVIEW SCRATCH (never merged): F1, a copy whose running candle the trade feed opened, asked for early, a roll, the press
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { __resetLiveSoonForTests } from './liveSoonSwitch'
import { V, pools } from './zzv'
import { Stream, flicked, at } from './zzpress.shared'
vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))
let db
beforeAll(() => { db = installFakeIndexedDB() })
beforeEach(() => {
  db._clear(); vi.useFakeTimers()
  localStorage.setItem('barspack.version', 'test'); localStorage.removeItem('uct.liveSoon'); __resetLiveSoonForTests()
  Stream.lagOf = null; Stream.all = []; Stream.rtt = 100; Stream.first = 'newest'; Stream.am = 1200; globalThis.EventSource = Stream
  vi.stubGlobal('requestAnimationFrame', (cb) => setTimeout(() => cb(0), 16)); vi.stubGlobal('cancelAnimationFrame', (id) => clearTimeout(id))
  for (const p of pools) p._resetForTests()
})
afterEach(() => { for (const p of pools) p._resetForTests(); vi.unstubAllGlobals(); vi.useRealTimers(); localStorage.removeItem('barspack.version'); __resetLiveSoonForTests() })
const out = {}
describe('F1 a chart flicked past, rested on again, a roll, the press', () => {
  for (const v of ['cand', 'prev']) {
    it(v, async () => {
      const g = await flicked(V[v], { roll: at(10, 5, 0) })
      out[v] = g; fs.mkdirSync('../remote-out', { recursive: true }); fs.writeFileSync('../remote-out/cand.tick.json', JSON.stringify(out, null, 1))
      expect(g.left, 'NON-VACUITY: it was left with the trade feed\'s candle').toBe('10:04 tick')
      expect(g.painted, 'the switch painted').toBeTruthy()
      expect({ stale: g.painted.stale, lacks: g.painted.lacks, wrong: g.painted.wrong, staleFor: g.staleFor }, JSON.stringify(g)).toEqual({ stale: null, lacks: [], wrong: [], staleFor: 0 })
    })
  }
})
