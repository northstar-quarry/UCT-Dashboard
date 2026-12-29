// REVIEW SCRATCH (never merged)
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import * as pool from './zzold_barsStreamManager'
import { run } from './zzfuzz.shared'
import { __resetServerClockForTests } from './serverClock'
vi.mock('../utils/afterPaint', () => ({ MAX_WAIT_MS: 250, afterPaint: (fn) => { let on = true; const t = setTimeout(() => { on = false; fn() }, 9); return () => { const w = on; on = false; clearTimeout(t); return w } } }))
beforeEach(() => { vi.useFakeTimers(); performance.getEntriesByType = (k) => (k === 'navigation' ? [{ nextHopProtocol: 'http/1.1' }] : []); vi.setSystemTime(1_800_000_000_000); __resetServerClockForTests({ wall: () => Date.now() }) })
afterEach(() => { vi.useRealTimers() })
const PART = 1, V = 'h1old', N = Number(process.env.ZZ_N || 110)
const sum = { v: V, part: PART, seeds: 0, opened: 0, frames: 0, switches: 0, backwards: 0, olderBucket: 0, gapAsks: 0, claimChecks: 0, openMs: 0, serverMs: 0, liveMs: 0, ge4Ms: 0, mostServer: 0, most: 0, mostSeed: null, mostRetiring: 0, claimsMissed: 0, claimsBefore: 0, holes: 0, atOnce: {}, notCarried: [], leftovers: [], claims: [], holesList: [], perVariant: {} }
describe('fuzz ' + V + PART, () => {
  it('runs', async () => {
    for (let i = 0; i < N; i++) {
      const seed = PART * 10_000 + i
      const kind = ['calm', 'faults', 'slow'][i % 3]
      const o = kind === 'calm' ? { slow: 0, fail: 0, dies: 0 } : kind === 'faults' ? {} : { slow: 0.6, fail: 0, dies: 0 }
      vi.setSystemTime(1_800_000_000_000 + i * 600_000); __resetServerClockForTests({ wall: () => Date.now() })
      const s = await run({ vi, pool, seed, hasEarly: false, o })
      sum.seeds++
      for (const k of ['opened', 'frames', 'switches', 'backwards', 'olderBucket', 'gapAsks', 'claimChecks', 'openMs', 'serverMs', 'liveMs', 'ge4Ms']) sum[k] += s[k]
      const pv = sum.perVariant[kind] ||= { missed: 0, before: 0, holes: 0, backwards: 0, gapAsks: 0, opened: 0, most: 0 }
      const missed = s.claims.filter((c) => c.type === 'missed')
      pv.missed += missed.length; pv.before += s.claims.length - missed.length; pv.holes += s.holes.length; pv.backwards += s.backwards; pv.gapAsks += s.gapAsks; pv.opened += s.opened; pv.most = Math.max(pv.most, s.most)
      sum.claimsMissed += missed.length; sum.claimsBefore += s.claims.length - missed.length; sum.holes += s.holes.length
      if (s.most > sum.most) { sum.most = s.most; sum.mostSeed = seed; sum.peak = s.peak }
      pv.openMs = (pv.openMs || 0) + s.openMs; pv.serverMs = (pv.serverMs || 0) + s.serverMs; pv.liveMs = (pv.liveMs || 0) + s.liveMs
      sum.mostServer = Math.max(sum.mostServer, s.mostServer); sum.mostRetiring = Math.max(sum.mostRetiring, s.mostRetiring)
      for (const [n, c] of Object.entries(s.atOnce)) sum.atOnce[n] = (sum.atOnce[n] || 0) + c
      if (s.notCarried.length) sum.notCarried.push({ seed, kind, k: s.notCarried })
      if (s.leftover.open !== s.leftover.want || s.leftover.retiring || s.after.open) sum.leftovers.push({ seed, kind, ...s.leftover, after: s.after })
      sum.claims.push(...missed.map((c) => ({ kind, ...c }))); sum.holesList.push(...s.holes.map((h) => ({ kind, ...h })))
    }
    sum.claims = sum.claims.slice(0, 60); sum.holesList = sum.holesList.slice(0, 60); sum.notCarried = sum.notCarried.slice(0, 20); sum.leftovers = sum.leftovers.slice(0, 20)
    fs.mkdirSync('../remote-out', { recursive: true })
    fs.writeFileSync('../remote-out/fuzz.' + V + PART + '.json', JSON.stringify(sum, null, 1))
    expect(performance.getEntriesByType('navigation')[0].nextHopProtocol, 'NON-VACUITY').toBe('http/1.1')
    expect(sum.seeds).toBe(N)
  }, 900_000)
})
