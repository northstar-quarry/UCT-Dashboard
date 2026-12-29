// REVIEW SCRATCH (never merged): random sessions, old code, the same seeds
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { __resetLiveSoonForTests } from './liveSoonSwitch'
import * as pool from '../../lib/zzold_barsStreamManager'
import { createBarStore } from './zzold_index'
import { createPrefetch } from './zzold_prefetch'
import { Stream, Real } from './zzpress.shared'
import { session } from './zze2e.shared'
vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))
const W = 'oldreal', V = { real: true, pool, createBarStore, createPrefetch, guess: false }, N = Number(process.env.ZZ_N || 120)
let db
beforeAll(() => { db = installFakeIndexedDB() })
beforeEach(() => {
  db._clear(); vi.useFakeTimers()
  localStorage.setItem('barspack.version', 'test'); localStorage.removeItem('uct.liveSoon'); __resetLiveSoonForTests()
  vi.stubGlobal('requestAnimationFrame', (cb) => setTimeout(() => cb(0), 16)); vi.stubGlobal('cancelAnimationFrame', (id) => clearTimeout(id))
  globalThis.EventSource = Stream
})
afterEach(() => { pool._resetForTests(); vi.unstubAllGlobals(); vi.useRealTimers(); localStorage.removeItem('barspack.version'); __resetLiveSoonForTests() })
describe('random sessions ' + W, () => {
  it('runs', async () => {
    const real = Date.now, sum = { v: W, n: 0, presses: 0, atOnce: 0, wrong: 0, wrongMs: 0, missing: 0, missingMs: 0, lacksMs: 0, staleMs: 0, staleN: 0, staleMax: 0, shownMs: 0, most: 0, left: {}, end: [], wait: [], bad: [] }
    for (let seed = 1; seed <= N; seed++) {
      Stream.lagOf = null; Real.lagOf = null; Stream.all = []; Stream.most = 0; pool._resetForTests(); db._clear()
      const g = await session(V, seed)
      sum.n++
      for (const k of ['presses', 'atOnce', 'wrong', 'wrongMs', 'missing', 'missingMs', 'lacksMs', 'staleMs', 'staleN', 'shownMs']) sum[k] += g[k]
      sum.staleMax = Math.max(sum.staleMax, g.staleMax)
      sum.most = Math.max(sum.most, g.most); sum.left[g.left] = (sum.left[g.left] || 0) + 1
      sum.end.push(...g.end); sum.wait.push(...g.wait); sum.bad.push(...g.bad)
      if (seed % 10 === 0) { const s = { ...sum, wait: undefined }; fs.mkdirSync('../remote-out', { recursive: true }); fs.writeFileSync('../remote-out/e2e.' + W + '.json', JSON.stringify(s, null, 1)) }
    }
    sum.wait.sort((a, b) => a - b); const q = (p) => sum.wait[Math.min(sum.wait.length - 1, Math.floor(sum.wait.length * p))]
    sum.wait = { n: sum.wait.length, p50: q(0.5), p90: q(0.9), p99: q(0.99) }
    fs.writeFileSync('../remote-out/e2e.' + W + '.json', JSON.stringify(sum, null, 1))
    expect(sum.n).toBe(N)
  }, 1_000_000)
})
