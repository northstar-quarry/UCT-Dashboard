// ⭐ (2026-12-08, review of #4330) ONE CLOCK FOR THE DAILY VERDICT, AND THE WARM AGREES WITH THE CHART.
// A PC whose clock runs 48 s SLOW, at 09:30:20 ET by the server (09:29:32 by the member's clock): the session is open,
// today's bar exists on the server, and a D copy that ends YESTERDAY is one session short.
//   DV1 the chart's verdict (dailyCachePaintVerdict at the server's time) refuses it: every rule inside the verdict reads
//       the time it was handed (the session walk read the member's clock: still before the open, nothing missing, 'ok')
//   DV2 the type-to-search warm reads the same clock, so it asks the network exactly when the chart will refuse
//   DV3 the chain names its clock: none given is never 'ok', and the walk throws rather than read the member's clock
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest'
import { pinWallClock } from '../testing/pinnedWallClock'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const world = vi.hoisted(() => ({ idb: {}, packUsable: false, packBars: {} }))
vi.mock('./barsIDB', () => ({
  idbGet: vi.fn(async (s, tf) => world.idb[`${s}_${tf}`] || null),
  idbPut: vi.fn(async () => {}),
  idbPutMonotonic: vi.fn(async () => null),
  mergeDelta: (a, b) => {
    const m = new Map(a.map((x) => [x.t, x])); for (const x of b) m.set(x.t, x)
    return [...m.values()].sort((x, y) => (x.t < y.t ? -1 : 1))
  },
}))
vi.mock('../hooks/useTickerMeta', () => ({ prefetchTickerMeta: vi.fn() }))
vi.mock('../lib/todayPackClient', () => ({
  todayPackUsable: () => world.packUsable,
  getTodayBar: (s) => world.packBars[s] || null,
}))

// Wed 2026-11-11: the MEMBER'S clock reads 09:29:32 ET (EST, UTC-5); the server's is 48 s ahead, 09:30:20
const clock = pinWallClock('2026-11-11T14:29:32Z')
afterAll(() => clock.restore())
const SLOW = 48_000

const { warmTypedSymbol, _noteWarmResult, __resetTypedWarm } = await import('./prefetchBars')
const { memClear, memPut: memPutRaw, memPeek: memPeekRaw } = await import('./barsMemCache')
const { dailyCachePaintVerdict, dailyMissingSessionsForPaint } = await import('./marketSession')
const serverClock = await import('../lib/serverClock')

const bar = (t, c = 1.5) => ({ t, o: 1, h: 2, l: 0.5, c, v: 1 })
const answer = (s) => ({ ok: true, status: 200, json: async () => ({ ticker: s, tf: 'D', bars: [bar('2026-11-10'), bar('2026-11-11', 1.8)] }) })

/** The page learned the server's clock from answers' Date headers (lib/serverClock: the live-prices poll, the bars lane). */
function learn() {
  serverClock.__resetServerClockForTests()
  for (let i = 0; i < 5; i++) {
    const m = serverClock.monoNow()
    serverClock.noteServerDate(new Date(Date.now() + SLOW).toUTCString(), { sentAt: m - 20, receivedAt: m + 20 })
  }
  const s = serverClock.serverNow()
  expect(Math.abs(s - (Date.now() + SLOW))).toBeLessThanOrEqual(1100)
  return s
}

beforeEach(() => {
  memClear()
  __resetTypedWarm()
  _noteWarmResult({ bars: [{ t: 1 }] })
  world.idb = {}; world.packUsable = false; world.packBars = {}
  try { localStorage.removeItem('barspack.version') } catch { /* jsdom */ }
})
afterEach(() => { vi.unstubAllGlobals(); serverClock.__resetServerClockForTests() })

describe('the daily verdict on a PC 48 s slow at the open', () => {
  it('DV1 a D copy ending yesterday is NOT painted as current at 09:30:20 by the server', () => {
    const now = learn()
    const savedAt = Date.UTC(2026, 10, 11, 1, 0)                     // written last evening (20:00 ET 11-10)
    expect(dailyMissingSessionsForPaint('2026-11-10', 2, now)).toEqual(['2026-11-11'])
    expect(dailyCachePaintVerdict('2026-11-10', savedAt, { hasSeed: false }, now)).toBe('no-local-today')
    // (with a today seed the chart supplies today's bar itself: that copy may paint, as at any other minute of the session)
    expect(dailyCachePaintVerdict('2026-11-10', savedAt, { hasSeed: true }, now)).toBe('ok')
  })

  it('DV2 the type-to-search warm asks the network exactly when the chart refuses (one clock: the server)', async () => {
    const now = learn()
    const savedAt = Date.UTC(2026, 10, 11, 1, 0)
    for (const seed of [false, true]) {
      memClear()
      __resetTypedWarm()
      const S = seed ? 'SEED' : 'NOSEED'
      const f = vi.fn(async () => answer(S))
      vi.stubGlobal('fetch', f)
      world.idb = { [`${S}_D`]: { bars: [bar('2026-10-01'), bar('2026-11-10')], savedAt } }
      world.packUsable = seed; world.packBars = seed ? { [S]: { o: 1, h: 2, l: 0.5, c: 1.6, v: 1 } } : {}
      const out = await warmTypedSymbol(S, 'D')
      const chartPaints = dailyCachePaintVerdict('2026-11-10', savedAt, { hasSeed: seed }, Math.max(now, serverClock.serverNow())) === 'ok'
      expect({ seed, out }).toEqual({ seed, out: chartPaints ? 'cache' : 'network' })
      expect(f).toHaveBeenCalledTimes(chartPaints ? 0 : 1)
    }
  })

  it('DV3 no clock named: never "ok", and the session walk refuses to guess', () => {
    expect(dailyCachePaintVerdict('2026-11-10', Date.now(), { hasSeed: true })).toBe('no-clock')
    expect(() => dailyMissingSessionsForPaint('2026-11-10', 2)).toThrow(TypeError)
  })
})

// (2026-12-08, second review of #4330) A REQUEST'S START IS STAMPED ON THE SAME CLOCK AS THE SAVED SET IT IS COMPARED WITH.
// `startedAt` meets `savedAt` (now the server's clock) in the monotonic merge's `curIsNewer` (barsMemCache.memPutMonotonic,
// barsIDB._putWhole / _putChunked). Stamped on a member clock 48 s SLOW, a set saved 20 s before the request began read as
// written AFTER it, and the merge kept that set's stale forming bar over the answer's.
describe('a request start on the server clock (the legacy warms, BARSTORE off)', () => {
  it('DV4 a PC 48 s slow: a set saved 20 s before the typed warm asked does not outrank the answer', async () => {
    learn()
    const S = 'STAMP'
    world.idb = { [`${S}_D`]: { bars: [bar('2026-10-01'), bar('2026-11-10')], savedAt: Date.UTC(2026, 10, 11, 1, 0) } }
    const f = vi.fn(async () => {
      // while the answer is on its way, a set saved 20 s BEFORE the request began lands (a promotion keeps its own stamp)
      memPutRaw(S, 'D', [bar('2026-11-10'), bar('2026-11-11', 1.0)], { savedAt: serverClock.serverStampNow() - 20_000 })
      return answer(S)
    })
    vi.stubGlobal('fetch', f)
    const out = await warmTypedSymbol(S, 'D')
    expect(f).toHaveBeenCalledTimes(1)
    expect(out).toBe('network')
    const held = memPeekRaw(S, 'D')
    expect(held[held.length - 1]).toEqual(bar('2026-11-11', 1.8))   // the answer's forming bar, not the stale 1.0
  })

  it("DV5 no legacy warm stamps a request's start on the member's clock", () => {
    const src = readFileSync(path.resolve(process.cwd(), 'src/utils/prefetchBars.js'), 'utf8')   // (vitest runs in app/)
    expect(src.match(/startedAt\s*=\s*Date\.now\(\)/g) ?? []).toEqual([])
    expect((src.match(/startedAt\s*=\s*serverStampNow\(\)/g) ?? []).length).toBe(7)
  })
})
