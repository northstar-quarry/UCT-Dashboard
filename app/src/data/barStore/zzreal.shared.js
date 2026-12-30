// REVIEW SCRATCH (never merged): random presses around a roll against a server that answers as bars-api does then
import { vi } from 'vitest'
import fs from 'node:fs'
import { Stream, Real, press, arrow, at } from './zzpress.shared'
import { OPEN } from './testing/fakeBarsServer'
import { __resetLiveSoonForTests } from './liveSoonSwitch'
import { pools } from './zzv'
export function before(db) {
  db._clear(); vi.useFakeTimers()
  localStorage.setItem('barspack.version', 'test'); localStorage.removeItem('uct.liveSoon'); __resetLiveSoonForTests()
  Object.assign(Stream, { lagOf: null, lag: 100, all: [], rtt: 100, first: 'newest', am: 1200, most: 0 }); Object.assign(Real, { lag: 900, market: 300, dev: true, lagOf: null, quiet: null, from: OPEN }); globalThis.EventSource = Stream
  vi.stubGlobal('requestAnimationFrame', (cb) => setTimeout(() => cb(0), 16)); vi.stubGlobal('cancelAnimationFrame', (id) => clearTimeout(id))
  for (const p of pools) p._resetForTests()
}
export function after() { for (const p of pools) p._resetForTests(); vi.unstubAllGlobals(); vi.useRealTimers(); localStorage.removeItem('barspack.version'); __resetLiveSoonForTests(); Stream.lagOf = null; Real.quiet = null; Real.from = OPEN; Real.cold = false; Stream.just = false }
export const save = (name, x) => { fs.mkdirSync('../remote-out', { recursive: true }); fs.writeFileSync(`../remote-out/${name}.json`, JSON.stringify(x, null, 1)) }

/** N random presses (or arrow keys on a row ahead); the same seeds for every version. */
export async function runReal(V, W, db, N, { ahead = false, seed: s0 = 4711, ask = [-900, 1500], prod = false, mid = false } = {}) {
  // (`mid`: any minute's roll, inside a 5m or 60m candle too; four names in ten are cold: the ask itself writes their series)
  let seed2 = 99
  const rnd2 = () => { seed2 = (seed2 * 1103515245 + 12345) % 2147483648; return seed2 / 2147483648 }
  let seed = s0
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
  const u = (a, b) => a + rnd() * (b - a)
  const ten = (x) => Math.round(x / 10) * 10
  const pick = (a) => a[Math.floor(rnd() * a.length)]
  const sum = { v: W, ahead, n: 0, painted: {}, asks: {}, forMs: { wrong: 0, missing: 0, lacks: 0, stale: 0, old: 0 }, seen: { wrong: 0, missing: 0, lacks: 0, stale: 0, old: 0 }, notPainted: 0, atOnce: 0, wait: [], bad: [] }
  Stream.just = V.just === true
  for (let i = 0; i < N; i++) {
    const r0 = rnd(), tf = mid ? (r0 < 0.3 ? '1' : r0 < 0.75 ? '5' : '60') : r0 < 0.6 ? '1' : '5'
    const m = tf === '1' || mid ? 5 + Math.floor(u(0, 40)) : 5 * Math.floor(u(1, 9))
    const roll = at(10 + Math.floor(u(0, 5)), m, 0)
    const askAt = ten(u(ask[0], ask[1]))
    const nSweep = rnd() < 0.5 ? 1 + Math.floor(u(0, 4)) : 0
    const sweep = []; let s = 0
    for (let j = 0; j < nSweep; j++) { s += ten(u(150, 700)); sweep.unshift(s) }
    const o = { tf, roll, ask: -askAt, sweep, press: askAt + ten(u(80, 1500)), rtt: rnd() < 0.1 ? ten(u(400, 1200)) : ten(u(80, 400)), lat: rnd() < 0.1 ? ten(u(300, 900)) : ten(u(40, 150)), visitedAgo: pick([20_000, 80_000, 300_000]), lane: pick(['hover', 'typed']), watch: 5000 }
    Object.assign(Stream, { lagOf: null, all: [], most: 0, am: ten(u(100, 1500)), first: rnd() < 0.8 ? 'newest' : 'all' })
    Real.market = ten(u(350, 600)); Object.assign(Real, { lag: Math.max(Real.market, Stream.am + ten(u(150, 500))), dev: rnd() < 0.5 })
    // (`prod`: the times measured on production, bars_live_ingest 2026-12-11: a name's minute bar 0.5 - 1.6 s after the minute, the
    //  market's first push 0.25 s after the first of them and written soon after, each name's row 0.3 - 1.0 s after its bar)
    if (prod) { Stream.am = ten(u(500, 1600)); Real.market = ten(u(850, 1200)); Object.assign(Real, { lag: Math.max(Real.market, Stream.am + ten(u(300, 1000))), dev: rnd() < 0.15 }) }
    Real.cold = mid && rnd2() < 0.4
    Stream.told.clear()
    for (const p of pools) p._resetForTests()
    db._clear()
    const g = ahead ? await arrow({ ...V, real: true }, o) : await press({ ...V, real: true }, o)
    sum.n++
    sum.asks[g.asks.length] = (sum.asks[g.asks.length] || 0) + 1
    if (!g.painted) { sum.notPainted++; sum.bad.push({ i, ...o, am: Stream.am, store: Real.lag, market: Real.market, dev: Real.dev, ...g }); continue }
    let any = false
    for (const k of ['wrong', 'missing', 'lacks', 'stale', 'old']) {
      const at0 = Array.isArray(g.painted[k]) ? g.painted[k].length > 0 : !!g.painted[k]
      if (at0) { sum.painted[k] = (sum.painted[k] || 0) + 1; any = true }
      const ms = g[k + 'For'] ?? 0
      if (ms) { sum.forMs[k] += ms; sum.seen[k]++; any = true }
    }
    if (g.painted.after === 0) sum.atOnce++
    sum.wait.push(g.painted.after)
    if (any) sum.bad.push({ i, tf, ask: askAt, press: o.press, sweep, rtt: o.rtt, lat: o.lat, visited: o.visitedAgo, lane: o.lane, am: Stream.am, store: Real.lag, market: Real.market, dev: Real.dev, streamAt: g.streamAt, atPress: g.atPress, painted: g.painted, wrongFor: g.wrongFor, missingFor: g.missingFor, lacksFor: g.lacksFor, staleFor: g.staleFor, oldFor: g.oldFor, cold: Real.cold, asks: g.asks })
  }
  sum.wait.sort((a, b) => a - b); const w = sum.wait; sum.wait = { p50: w[Math.floor(w.length / 2)], p90: w[Math.floor(w.length * 0.9)], max: w.at(-1), mean: Math.round(w.reduce((a, b) => a + b, 0) / w.length) }
  save(`real${prod ? 'P' : ''}${mid ? 'M' : ''}${ahead ? '.ahead' : ''}.${W}`, sum)
  return sum
}
