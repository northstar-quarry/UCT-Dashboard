// REVIEW SCRATCH (never merged): random presses around a roll, the same seeds for the new and the old code
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { __resetLiveSoonForTests } from './liveSoonSwitch'
import * as pool from '../../lib/zzold_barsStreamManager'
import { createBarStore } from './zzold_index'
import { createPrefetch } from './zzold_prefetch'
import { Stream, press, at } from './zzpress.shared'
vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))
const W = 'old', V = { pool, createBarStore, createPrefetch }, N = Number(process.env.ZZ_N || 240)
let db
beforeAll(() => { db = installFakeIndexedDB() })
beforeEach(() => {
  db._clear(); vi.useFakeTimers()
  localStorage.setItem('barspack.version', 'test'); localStorage.removeItem('uct.liveSoon'); __resetLiveSoonForTests()
  vi.stubGlobal('requestAnimationFrame', (cb) => setTimeout(() => cb(0), 16)); vi.stubGlobal('cancelAnimationFrame', (id) => clearTimeout(id))
  globalThis.EventSource = Stream
})
afterEach(() => { pool._resetForTests(); vi.unstubAllGlobals(); vi.useRealTimers(); localStorage.removeItem('barspack.version'); __resetLiveSoonForTests() })
describe('random presses ' + W, () => {
  it('runs', async () => {
    let seed = 4711
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
    const u = (a, b) => a + rnd() * (b - a)
    const ten = (x) => Math.round(x / 10) * 10
    const pick = (a) => a[Math.floor(rnd() * a.length)]
    const sum = { v: W, n: 0, paintedWrong: 0, paintedMissing: 0, wrongAfter: 0, missingAfter: 0, notPainted: 0, atOnce: 0, wait: [], wrongFor: [], bad: [], most: 0 }
    for (let i = 0; i < N; i++) {
      const tf = rnd() < 0.6 ? '1' : '5'
      const m = tf === '1' ? 5 + Math.floor(u(0, 40)) : 5 * Math.floor(u(1, 9))
      const roll = at(10 + Math.floor(u(0, 5)), m, 0)
      const ask = ten(u(0, 700))
      const nSweep = rnd() < 0.5 ? 1 + Math.floor(u(0, 4)) : 0
      const sweep = []; let s = 0
      for (let j = 0; j < nSweep; j++) { s += ten(u(150, 700)); sweep.unshift(s) }
      const o = { tf, roll, ask, sweep, press: ten(u(80, 1500)), rtt: rnd() < 0.1 ? ten(u(400, 1200)) : ten(u(80, 400)), lat: rnd() < 0.1 ? ten(u(300, 900)) : ten(u(40, 150)), visitedAgo: pick([20_000, 80_000, 300_000]), lane: pick(['hover', 'typed']), watch: 3000 }
      Stream.lagOf = null; Stream.all = []; Stream.most = 0; Stream.am = ten(u(100, 1500)); Stream.first = rnd() < 0.7 ? 'newest' : 'all'
      pool._resetForTests(); db._clear()
      const g = await press(V, o)
      sum.n++
      sum.most = Math.max(sum.most, Stream.most)
      if (!g.painted) sum.notPainted++
      const w = !!g.painted?.wrong?.length, mi = !!g.painted?.missing?.length
      if (w) sum.paintedWrong++
      if (mi) sum.paintedMissing++
      if (g.wrongFor) { sum.wrongAfter++; sum.wrongFor.push(g.wrongFor) }
      if (g.missingFor) sum.missingAfter++
      if (g.painted?.after === 0) sum.atOnce++
      if (g.painted) sum.wait.push(g.painted.after)
      if (w || mi || g.wrongFor || g.missingFor) sum.bad.push({ i, ...o, am: Stream.am, first: Stream.first, ...g })
    }
    sum.wait.sort((a, b) => a - b); sum.wait = { p50: sum.wait[Math.floor(sum.wait.length / 2)], p90: sum.wait[Math.floor(sum.wait.length * 0.9)], max: sum.wait.at(-1) }
    fs.mkdirSync('../remote-out', { recursive: true }); fs.writeFileSync('../remote-out/pressdense.' + W + '.json', JSON.stringify(sum, null, 1))
    expect(sum.n).toBe(N)
  }, 900_000)
})
