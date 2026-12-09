// ⭐ THE MINUTE FEED ROLLS HELD 5m-60m COPIES FORWARD AT THEIR BUCKET'S ROLL (2026-12-09, minuteFeed.js header: 5m-60m).
// Real registry, real reducer, the real minute-frame consumer (its chain / INCOMPLETE / link check), real frame bytes.
//
//   PARITY      P1 the real publisher's day frames, replayed, roll EXACTLY the bars GET /api/bars SERVES of the same
//                  minutes (tests/fixtures/minute_frames/day_<name>.served.json: the real route over a real store the live
//                  tier's own ingest filled, tests/test_minute_rollup_served.py): 5m, 15m, 30m and the session 60m,
//                  the 15:30 short hour, a 13:00 half day
//               P2 ...but never over a copy whose newest server bar is from before the open (its minutes are never kept)
//               P3 a name with a quiet minute in every bucket is never rolled (no bar never proves a minute empty)
//   ROLL        R1 a bucket rolls at its LAST minute's frame, not before, and the switch's own count then reads it current
//               R2 a forming bar of the bucket, stamped after the rolled revision, is closed with the ROLLED values
//   NEVER A HOLE R3 a quiet minute stops the walk (the next bucket, whole, waits too)   R4 an INCOMPLETE frame   R5 a missed frame
//               R6 a REPLACE inside a later, complete bucket over a hole is never rolled ahead of the hole
//               R7 the overnight is never stepped over
//               R7b a bucket the reducer refuses (the server sealed it) ends the walk: the bucket after it is not rolled
//   RECORDS     R8 a REPLACE for a minute of a bucket already rolled rolls that bucket again, corrected
//   THE SERVER'S OWN BAR  A1 a copy whose newest server bar is NOT the rollup of its kept minutes (a provider bar) is not
//                  rolled, until an answer whose newest bar is   A2 one whose minutes the page did not keep: unproven, not
//                  rolled   A3 a minute priced finer than the server's grain, or with a fractional volume, is never rolled
//   LEFT ALONE  R9 a key a chart is on, a saved copy, the '60e' and D keys          R10 1m and 5m keys of one name are both fed
//   COST        R11 a held 5m key alone is something to feed (the page polls), and its symbol is read from a frame
import { describe, it, expect, vi, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createRegistry } from './registry'
import { createMinuteFeeder, ROLL_TFS } from './minuteFeed'
import { ACTION, keyOf } from './types'
import { createMinuteFrameConsumer } from '../../lib/minuteFrames/consumer'
import { decodeFrame, todayFrames, KIND_REPLACE } from '../../lib/minuteFrames/codec'
import { writeFrame, statusResponse } from '../../lib/minuteFrames/testing/frameWriter'
import { barsBehindFrontier } from '../../utils/marketSession'

const fixture = (name) => fs.readFileSync(path.resolve(globalThis.process.cwd(), '..', 'tests/fixtures/minute_frames', name))
const json = (name) => JSON.parse(fixture(name).toString('utf8'))
const GRID = { '1': 'eth-clock', '5': 'eth-clock', '15': 'eth-clock', '30': 'eth-clock', '60': 'rth-tv' }

afterEach(() => { vi.useRealTimers() })

/** A registry, the feeder and a tail-only consumer, on a clock the frames move (each frame lands 6 s after its minute). */
function world({ at0 }) {
  const clock = { ms: at0 }
  const active = new Set()
  const registry = createRegistry({ ctx: () => ({ nowMs: clock.ms }) })
  const feeder = createMinuteFeeder({ registry, isActive: (k) => active.has(k), sliceMs: Infinity })
  const consumer = createMinuteFrameConsumer({
    sink: feeder.sink, tailOnly: true, rollup: { tfs: ['1'], accept: feeder.accept },
    now: () => clock.ms, fetchImpl: async () => statusResponse(404), setTimer: () => 0, clearTimer: () => {},
  })
  return {
    clock, active, registry, feeder,
    /** The SERVER's answer for (sym, tf): closed rows [[t,o,h,l,c,v]...], all sealed; an optional forming bar `dev`. */
    answer(sym, tf, rows, { dev = null, session = 'rth', seal = null } = {}) {
      const k = keyOf({ sym, tf, session })
      const last = rows.length ? rows[rows.length - 1][0] : null
      return registry.dispatch(k, {
        type: ACTION.REST_FULL,
        payload: {
          ticker: sym, tf: tf === '60e' ? '60' : tf, contract: 1, grid: tf === '60e' ? 'eth-clock' : (GRID[tf] ?? 'plain'),
          session, cache_key: `b1:${sym}:${tf === '60e' ? '60' : tf}:${tf === '60e' ? 'eth-clock' : (GRID[tf] ?? 'plain')}`,
          series_rev: clock.ms, history_rev: 1, verified_through: Math.floor(clock.ms / 1000), tail_status: 'verified',
          complete_through: seal ?? (last == null ? null : last + 60), bars: rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v })),
          developing: dev,
        },
      })
    },
    apply(frame) { clock.ms = (frame.minute + 1) * 60_000 + 6000; return consumer.applyFrame(frame) },
    rows: (sym, tf, from = -Infinity, session = 'rth') =>
      (registry.peek(keyOf({ sym, tf, session }))?.bars ?? []).filter((b) => b.t >= from).map((b) => [b.t, b.o, b.h, b.l, b.c, b.v]),
    snap: (sym, tf, session = 'rth') => registry.peek(keyOf({ sym, tf, session })),
  }
}

// ── PARITY: the server's REST chain, over the minutes the real publisher's frames carry ──────────────────────────────

describe.each(['regular', 'halfday'])('P the %s day: rolled bars ARE the bars /api/bars serves', (name) => {
  const served = json(`day_${name}.served.json`).bars
  const ws = json(`day_${name}.json`).expected
  const frames = [...todayFrames(new Uint8Array(fixture(`day_${name}.today.bin`)))]
  const open = served.DENSE['5'][0][0]                                    // 09:30 ET of the day (unix s)
  const strip = (rows) => rows.map((r) => r.slice(0, 6))

  function replay(answers) {
    const w = world({ at0: open * 1000 - 60_000 })
    for (const [sym, tf, rows] of answers) w.answer(sym, tf, rows)
    for (const f of frames) w.apply(f)
    return w
  }

  for (const tf of ROLL_TFS) {
    it(`P1 ${tf}: over a copy answered through the first bucket, every later bucket of the session rolls exactly`, () => {
      const w = replay(['DENSE', 'RTHONLY'].map((sym) => [sym, tf, strip(served[sym][tf].slice(0, 1))]))
      for (const sym of ['DENSE', 'RTHONLY']) expect(w.rows(sym, tf, open)).toEqual(strip(served[sym][tf]))
      expect(w.feeder.stats()).toMatchObject({ rolled: 2 * (served.DENSE[tf].length - 1), rejected: 0 })
    })

    it(`P2 ${tf}: over a copy whose newest server bar is from before the open, nothing rolls (unproven: the switch asks)`, () => {
      const pre = ws.DENSE[tf].filter((r) => r[0] < open)
      expect(pre.length).toBeGreaterThan(0)
      const w = replay([['DENSE', tf, pre]])
      expect(w.rows('DENSE', tf, open)).toEqual([])
      expect(w.feeder.stats()).toMatchObject({ rolled: 0, disagreed: 0 })
    })

    it(`P3 ${tf}: a name with a quiet minute in every bucket is never rolled`, () => {
      const w = replay([['THIN', tf, strip(served.THIN[tf].slice(0, 1))]])
      expect(w.rows('THIN', tf, open)).toEqual(strip(served.THIN[tf].slice(0, 1)))
      expect(w.feeder.stats().rolled).toBe(0)
    })
  }
})

// ── the rules, on synthetic frames ───────────────────────────────────────────────────────────────────────────────────

const OPEN_MIN = Date.UTC(2026, 10, 10, 14, 30) / 60000          // Tue 2026-11-10 09:30 ET, as a unix minute
const M = (n) => OPEN_MIN + n                                     // unix minute of 09:30 + n
const T = (n) => M(n) * 60
/** Minute n's bar; `px` shifts it (a different observation of the same minute). */
const bar = (n, px = 0) => ({ o: 10 + n + px, h: 11 + n + px + (n % 3), l: 9 + n + px - (n % 2), c: 10.5 + n + px, v: 100 + n })
const rec = (sym, n, px = 0) => ({ sym, ...bar(n, px) })
/** The server's 5m row of bucket [n, n+5): open of the first, highest high, lowest low, close of the last, summed volume. */
function agg(n, len = 5, px = {}) {
  const ms = Array.from({ length: len }, (_, i) => bar(n + i, px[n + i] ?? 0))
  return [T(n), ms[0].o, Math.max(...ms.map((b) => b.h)), Math.min(...ms.map((b) => b.l)), ms[len - 1].c, ms.reduce((a, b) => a + b.v, 0)]
}

function synth() {
  vi.useFakeTimers({ toFake: ['Date'] })
  const w = world({ at0: (M(25) + 1) * 60_000 + 3000 })
  vi.setSystemTime(w.clock.ms)
  return {
    ...w,
    frame(n, { rows = [rec('AAA', n), rec('BBB', n)], blocks = [], ...opts } = {}) {
      const r = w.apply(decodeFrame(writeFrame({ minute: M(n), blocks: [{ rows }, ...blocks], ...opts })))
      vi.setSystemTime(w.clock.ms)
      return r
    },
    frames(from, to, opts) { for (let n = from; n <= to; n++) this.frame(n, opts) },
    /** The 5m copy answered through the bucket that starts at 09:30 + `n` (rows 09:00 ..). */
    answer5(sym, n, o = {}) {
      const rows = []
      for (let k = -30; k <= n; k += 5) rows.push(agg(k))
      return w.answer(sym, '5', rows, o)
    },
  }
}

describe('R roll', () => {
  it('R1 a bucket rolls at its LAST minute frame, not before; the switch count then reads the copy current', () => {
    const w = synth()
    w.answer5('AAA', 25)                                          // 09:55 closed, answered 09:56:03
    w.frames(25, 29)                                              // 09:55 - 09:59: the answered bucket, every minute kept...
    w.frames(30, 33)                                              // 10:00 - 10:03: four minutes of the 10:00 bucket
    expect(w.rows('AAA', '5').at(-1)[0]).toBe(T(25))
    expect(barsBehindFrontier(T(25), '5', w.clock.ms)).toBe(0)    // 10:04:06: 09:55 still the newest closed bucket
    w.frame(34)                                                   // 10:04 lands at 10:05:06
    expect(barsBehindFrontier(T(25), '5', w.clock.ms)).toBe(1)    // the old copy would be behind here: the switch asked
    expect(w.rows('AAA', '5').at(-1)).toEqual(agg(30))
    expect(w.snap('AAA', '5').bars.at(-1)).toMatchObject({ src: 'final', fin: true, rev: (M(34) + 1) * 60_000 })
    expect(barsBehindFrontier(w.rows('AAA', '5').at(-1)[0], '5', w.clock.ms)).toBe(0)   // ...and now paints as it is
    expect(w.feeder.stats()).toMatchObject({ rolled: 1, rejected: 0 })
  })

  it('R2 a forming bar of the bucket stamped AFTER the rolled revision is closed with the ROLLED values, never the partial', () => {
    const w = synth()
    w.answer5('AAA', 25)
    w.frames(25, 33)
    w.clock.ms = (M(35) * 60_000) + 2000                          // 10:05:02: a later answer still shows 10:00 forming
    w.answer5('AAA', 25, { dev: { t: T(30), o: 40, h: 41, l: 39.5, c: 40.2, v: 7, rev: w.clock.ms } })
    expect(w.snap('AAA', '5').developing).toMatchObject({ t: T(30), v: 7 })
    w.frame(34)                                                   // the rolled bar's revision 10:05:00.000 is OLDER
    expect(w.snap('AAA', '5').developing).toBe(null)
    expect(w.rows('AAA', '5').at(-1)).toEqual(agg(30))
  })
})

describe('R never a hole', () => {
  it('R3 a quiet minute (a complete frame without the name) stops the walk; the next bucket, whole, waits too', () => {
    const w = synth()
    w.answer5('AAA', 25)
    w.frames(26, 31)
    w.frame(32, { rows: [rec('BBB', 32)] })                       // 10:02: AAA did not trade, or its bar is late
    w.frames(33, 39)                                              // 10:05 - 10:09 complete
    expect(w.rows('AAA', '5').at(-1)[0]).toBe(T(25))
    expect(w.feeder.stats().rolled).toBe(0)
  })

  it('R4 an INCOMPLETE frame inside the bucket: not rolled', () => {
    const w = synth()
    w.answer5('AAA', 25)
    w.frames(26, 31)
    w.frame(32, { incomplete: true })
    w.frames(33, 34)
    expect(w.rows('AAA', '5').at(-1)[0]).toBe(T(25))
  })

  it('R5 a frame that never arrived inside the bucket: not rolled', () => {
    const w = synth()
    w.answer5('AAA', 25)
    w.frames(26, 31)
    w.frames(33, 34)                                              // 10:02 missed (prev_seq says it exists)
    expect(w.rows('AAA', '5').at(-1)[0]).toBe(T(25))
  })

  it('R6 a REPLACE for a minute of a later, complete bucket over a hole is never rolled ahead of the hole', () => {
    const w = synth()
    w.answer5('AAA', 25)
    w.frames(26, 31)
    w.frame(32, { rows: [rec('BBB', 32)] })                       // the hole: 10:02
    w.frames(33, 39)
    w.frame(40, { blocks: [{ minute: M(36), kind: KIND_REPLACE, rows: [rec('AAA', 36, 0.25)] }] })
    expect(w.rows('AAA', '5').at(-1)[0]).toBe(T(25))
    expect(w.rows('AAA', '5', T(30))).toEqual([])
  })

  it('R7 a copy whose newest closed row is the previous session close: the overnight is never stepped over', () => {
    const w = synth()
    const yday = T(0) - 86400
    w.answer('AAA', '5', [[yday + 6 * 3600 + 25 * 60, 1, 2, 0.5, 1.5, 10]])   // 15:55 yesterday
    w.frames(0, 9)                                                // today's 09:30 and 09:35 buckets, whole
    expect(w.rows('AAA', '5').map((r) => r[0])).toEqual([yday + 6 * 3600 + 25 * 60])
  })
})

describe('R never a hole · the reducer has the last word', () => {
  it('R7b a bucket the reducer refuses (inside the span the server sealed) ends the walk: the next one is not rolled', () => {
    const w = synth()
    w.answer5('AAA', 25, { seal: T(35) })                         // the server's seal covers 10:00-10:04 (no row: none traded)
    w.frames(25, 39)                                              // ...though this page holds a bar for each of its minutes
    expect(w.rows('AAA', '5', T(30))).toEqual([])                 // 10:00 refused, and 10:05 never rolled over the hole
    expect(w.feeder.stats()).toMatchObject({ rolled: 0 })
    expect(w.feeder.stats().rejected).toBeGreaterThan(0)
  })
})

describe('R records', () => {
  it('R8 a REPLACE for a minute of a bucket already rolled rolls that bucket again, with the corrected minute', () => {
    const w = synth()
    w.answer5('AAA', 25)
    w.frames(25, 34)
    expect(w.rows('AAA', '5').at(-1)).toEqual(agg(30))
    w.frame(35, { blocks: [{ minute: M(32), kind: KIND_REPLACE, rows: [rec('AAA', 32, 5)] }] })
    expect(w.rows('AAA', '5', T(30))[0]).toEqual(agg(30, 5, { [32]: 5 }))
    expect(w.feeder.stats().corrected).toBe(1)
  })
})

describe("A the server's own bar: a copy is rolled only while its newest server bar IS the rollup of the kept minutes", () => {
  it('A1 a provider bar (the same bucket, another volume) stops the rolls, until an answer whose newest bar agrees', () => {
    const w = synth()
    const rows = []
    for (let k = -30; k <= 25; k += 5) rows.push(agg(k))
    rows[rows.length - 1] = [...agg(25).slice(0, 5), agg(25)[5] + 3]      // 09:55 from the provider: its volume differs
    w.answer('AAA', '5', rows)
    w.frames(25, 39)                                              // 10:00 and 10:05, every minute kept
    expect(w.rows('AAA', '5').at(-1)[0]).toBe(T(25))
    expect(w.feeder.stats()).toMatchObject({ rolled: 0, disagreed: 1 })
    w.answer5('AAA', 35)                                          // the next answer: 10:05 the stream's own bar
    w.frames(40, 44)
    expect(w.rows('AAA', '5').at(-1)).toEqual(agg(40))
    expect(w.feeder.stats()).toMatchObject({ rolled: 1, disagreed: 1 })
  })

  it('A1b a later answer that replaces the AGREED bar with a provider bar of the same bucket stops the rolls (the verdict is per value)', () => {
    const w = synth()
    w.answer5('AAA', 25)
    w.frames(25, 29)                                              // 09:55 agreed (every minute kept), nothing to roll yet
    const rows = []
    for (let k = -30; k <= 25; k += 5) rows.push(agg(k))
    rows[rows.length - 1] = [...agg(25).slice(0, 5), agg(25)[5] + 3]      // the server's 09:55 now the provider's
    w.answer('AAA', '5', rows)
    w.frames(30, 34)
    expect(w.rows('AAA', '5').at(-1)).toEqual(rows.at(-1))
    expect(w.feeder.stats()).toMatchObject({ rolled: 0, disagreed: 1 })
  })

  it('A2 a newest server bar whose minutes the page did not keep (answered before the name was read) is unproven: not rolled', () => {
    const w = synth()
    w.answer5('AAA', 25)
    w.frames(26, 34)                                              // 09:55 itself never kept: 10:00 whole, but not rolled
    expect(w.rows('AAA', '5').at(-1)[0]).toBe(T(25))
    expect(w.feeder.stats()).toMatchObject({ rolled: 0, disagreed: 0 })
  })

  it('A2b a copy the server answered with no closed row of its own (its rows a saved copy) is unproven: not rolled', () => {
    const w = synth()
    w.registry.dispatch(keyOf({ sym: 'AAA', tf: '5' }), { type: ACTION.MEM_HIT, payload: {
      bars: [agg(20), agg(25)].map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v })),
      complete_through: T(25) + 300, cache_key: 'b1:AAA:5:eth-clock', history_rev: 1, series_rev: w.clock.ms,
    } })
    w.answer('AAA', '5', [], { dev: { t: T(30), o: 40, h: 41, l: 39.5, c: 40.2, v: 7, rev: w.clock.ms } })
    const s = w.snap('AAA', '5')
    expect(s.restSeen).toBe(true)
    expect(s.bars.length).toBeGreaterThan(0)
    expect(s.bars.some((b) => b.src === 'rest')).toBe(false)     // (the premise: no closed row is the server's)
    w.frames(25, 39)
    expect(w.rows('AAA', '5').at(-1)[0]).toBe(T(25))
    expect(w.feeder.stats().rolled).toBe(0)
  })

  it('A3 a minute priced finer than the server grain, or with a fractional volume, is never rolled (the server serves it as sent)', () => {
    for (const odd of [{ h: 41.123456 }, { v: 130.5 }]) {
      const w = synth()
      w.answer5('AAA', 25)
      w.frames(25, 31)
      w.frame(32, { rows: [{ ...rec('AAA', 32), ...odd }, rec('BBB', 32)] })
      w.frames(33, 34)
      expect(w.rows('AAA', '5').at(-1)[0]).toBe(T(25))
      w.frames(35, 39)
      expect(w.rows('AAA', '5').at(-1)[0]).toBe(T(25))         // ...and the walk stops there: nothing is stepped over
    }
  })
})

describe('R left alone, and what is fed', () => {
  it('R9 a key a chart is on, a saved copy, the extended 60m and D keys are never rolled', () => {
    const w = synth()
    w.answer5('AAA', 25)
    w.active.add(keyOf({ sym: 'AAA', tf: '5' }))
    w.registry.dispatch(keyOf({ sym: 'BBB', tf: '5' }), { type: ACTION.MEM_HIT, payload: {
      bars: [agg(20), agg(25)].map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v })), sealed_spans: [[T(20), T(25)]],
      complete_through: T(25) + 300, cache_key: 'b1:BBB:5:eth-clock', history_rev: 1, series_rev: w.clock.ms,
    } })
    expect(w.snap('BBB', '5')).toMatchObject({ restSeen: false, needsFull: false })
    const saved = w.rows('BBB', '5')
    w.answer('AAA', '60e', [[T(-30), 1, 2, 0.5, 1.5, 10]], { session: 'eth' })      // 09:00-10:00 clock hour
    w.answer('AAA', 'D', [[Date.UTC(2026, 10, 9) / 1000, 1, 2, 0.5, 1.5, 10]])
    w.frames(26, 34)
    w.frames(35, 90)                                              // 10:00 - 11:00 whole: a clock hour every minute of which is kept
    expect(w.rows('AAA', '5').at(-1)[0]).toBe(T(25))
    expect(w.rows('BBB', '5')).toEqual(saved)
    expect(w.rows('AAA', '60e', -Infinity, 'eth').map((r) => r[0])).toEqual([T(-30)])
    expect(w.rows('AAA', 'D')).toHaveLength(1)
    expect(w.feeder.stats().rolled).toBe(0)
  })

  it('R10 a 1m and a 5m key of the same name are both brought forward by the same frames', () => {
    const w = synth()
    w.answer5('AAA', 25)
    w.answer('AAA', '1', [[T(24), 1, 2, 0.5, 1.5, 10]])
    w.frames(25, 34)
    expect(w.rows('AAA', '5').at(-1)).toEqual(agg(30))
    expect(w.rows('AAA', '1').at(-1)[0]).toBe(T(34))
  })

  it('R11 a held 5m key alone is something to feed, and only its symbol is read from a frame', () => {
    const w = synth()
    expect(w.feeder.wanted()).toBe(false)
    w.answer5('AAA', 25)
    expect(w.feeder.wanted()).toBe(true)
    expect(w.feeder.accept('AAA')).toBe(true)
    expect(w.feeder.accept('BBB')).toBe(false)
  })
})
