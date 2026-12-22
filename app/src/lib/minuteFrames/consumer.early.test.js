// @vitest-environment node
// ⭐ THE EARLY FILE (consumer.js header, 2026-12-15). The frame of a minute comes the publisher's grace (5 s) after it, and
// the device applied it ~6-7 s after the boundary (the rig, 12-14/12-15). A head naming `early_ms` has the consumer read the
// minute's early file `early_ms` + PUBLISH_MARGIN_MS after its end and apply it as the frame's own minute; the frame then
// comes as before and is the only one that moves the chain.
//   C1 (red first) the early file is read when it can be out (2.5 s + EARLY_MARGIN_MS), applied, and the sink is told; the
//      frame follows at 5.7 s and is the only thing that moves lastSeq
//   C2 (red first) field by field: the sink holds, after the early file, exactly the 1m bars the frame then repeats
//   C4 CONTROL: a head without `early_ms` (an older publisher): no early file is ever asked, the timing is as before
//   C5 a device one minute behind takes the frame, never the early file
// ⭐ ASKED FOR WHEN IT CAN BE OUT, AND AGAIN UNTIL IT IS (2026-12-21, consumer.js header):
//   E1 (red first) a head naming `early_min_ms` (the publisher builds the file when the minute's burst is in): the first
//      ask is timed from it; one not below `early_ms`, or not a number: from `early_ms`
//   E2 (red first) a file not there yet is asked again every EARLY_RETRY_MS, applied the moment it is out, once
//   E3 a file that never comes: asked until its frame's read is near, never past it, and the frame is read at its time
//   E4 (red first) EARLY_MISSES_OFF minutes without one PAUSE it for EARLY_PAUSE_MS, not for the day: then ONE ask at the
//      old time; there, it is asked as before; not there, it pauses again (one request a pause)
//   E5 the asks of one minute are bounded (EARLY_TRIES_MAX) even on a clock that stands still
//   E6 a file that is there but is not this minute's (another minute's bytes) is not applied and not asked again
//   E7 the misses are counted IN A ROW: a minute that had its file starts the count again
//   E8 (review of #5783, C5; red first) the first ask FOLLOWS where the file was last found: EARLY_ADAPT_BACK_MS before
//      that lag, never before the earliest it can be built, never after the old time (a file that leaves at the
//      publisher's deadline is no longer three or four certain 404s a minute)
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import { hhmmOfSeq, todayFrames, KIND_ONTIME } from './codec'
import {
  createMinuteFrameConsumer, DEFAULT_BASE, PUBLISH_MARGIN_MS, EARLY_MISSES_OFF, EARLY_MARGIN_MS, EARLY_JITTER_MS,
  EARLY_RETRY_MS, EARLY_TRIES_MAX, EARLY_PAUSE_MS, EARLY_ADAPT_BACK_MS, STEP_MIN_MS, TIMED_JITTER_MS,
} from './consumer'
import { createMemorySink } from './memorySink'

const raw = new Uint8Array(fs.readFileSync(new URL('../../../../tests/fixtures/minute_frames/day_regular.today.bin', import.meta.url)))
const u32 = (b, p) => (b[p] | (b[p + 1] << 8) | (b[p + 2] << 16)) + b[p + 3] * 16777216
const FRAMES = []
for (let pos = 16; pos < raw.length - 12;) { const len = u32(raw, pos); FRAMES.push(raw.slice(pos + 4, pos + 4 + len)); pos += 4 + len }
const DECODED = [...todayFrames(raw)]
const at = (hh, mm, ss = 0) => Date.UTC(2026, 10, 18, hh + 5, mm, ss)
const seqAt = (hh, mm) => (hh - 4) * 60 + mm
const EARLY_MS = 2500

/** A device current through 13:59 at 14:00:08, on an edge whose newest frame is `state.file`, whose newest early file is
 *  `state.early` (the frame's own bytes stand in for it: the same encoder, the reader takes only what it may; `state.earlyAt`:
 *  seq -> the clock time one is out from), and whose head names `early_ms` unless `early: false` (`earlyMin`: its
 *  `early_min_ms`). `random`: the consumer's jitter source (0: none). */
async function device({ early = true, earlyMin = undefined, random = () => 0 } = {}) {
  const state = { file: seqAt(13, 59), head: seqAt(13, 59), early: null, earlyAt: {} }
  const asked = []
  const clock = { ms: at(14, 0, 8) }
  const t = { fire: null, due: 0 }
  const fetchImpl = async (url) => {
    const file = String(url).slice(DEFAULT_BASE.length + 1).split('/')[1]
    asked.push({ file, at: clock.ms })
    if (file === 'head.json') {
      return new Response(JSON.stringify({ day: 20261118, seq: state.head, today_seq: null, grace_ms: 5000, ...(early ? { early_ms: EARLY_MS } : {}), ...(earlyMin !== undefined ? { early_min_ms: earlyMin } : {}) }))
    }
    const m = /^(\d{4})(\.early)?\.bin$/.exec(file)
    const seq = m ? FRAMES.findIndex((_, s) => hhmmOfSeq(s) === m[1]) : -1
    const out = m?.[2] ? seq >= 0 && ((state.early != null && seq <= state.early) || (state.earlyAt[seq] != null && clock.ms >= state.earlyAt[seq]))
      : seq >= 0 && seq <= state.file
    // (`state.earlyWrong`: the early file answers with ANOTHER minute's bytes)
    return out ? new Response(FRAMES[m?.[2] && state.earlyWrong ? seq - 5 : seq]) : new Response('{}', { status: 404 })
  }
  const sink = createMemorySink()
  const earlies = []
  sink.early = (info) => earlies.push({ ...info, at: clock.ms })
  const c = createMinuteFrameConsumer({
    sink, fetchImpl, now: () => clock.ms, isVisible: () => true, random,
    setTimer: (fn, ms) => { t.fire = fn; t.due = clock.ms + ms; return 1 }, clearTimer: () => {},
  })
  c.start()
  await t.fire()
  expect(c.status().lastSeq, 'NON-VACUITY: current at the start').toBe(seqAt(13, 59))
  asked.length = 0
  const run = async (until) => {
    for (let n = 0; t.due <= until; n++) {
      if (n > 500) throw new Error('the timer spins')
      clock.ms = Math.max(clock.ms, t.due)
      await t.fire()
    }
    clock.ms = until
  }
  return { c, sink, earlies, state, asked, clock, t, run, last: () => c.status().lastSeq }
}

const onTime = (seq) => {
  const f = DECODED.find((x) => x.seq === seq)
  const out = new Map()
  for (const blk of f.blocks) {
    if (blk.kind !== KIND_ONTIME || blk.minute !== f.minute) continue
    for (let i = blk.start; i < blk.end; i++) out.set(f.symbols[f.sym[i]], [f.o[i], f.h[i], f.l[i], f.c[i], f.v[i]])
  }
  return { minute: f.minute, rows: out }
}

describe('the early file', () => {
  it('C1 read when due, applied, the sink told; the frame follows as before and alone moves the chain', async () => {
    const d = await device()
    expect(d.t.due, 'the early file of 14:00 is due first').toBe(at(14, 1, 0) + EARLY_MS + EARLY_MARGIN_MS)
    d.state.early = seqAt(14, 0)
    const frames = d.sink.frames.length
    await d.run(at(14, 1, 4))
    expect(d.asked.map((a) => [a.file, a.at])).toEqual([['1400.early.bin', at(14, 1, 0) + EARLY_MS + EARLY_MARGIN_MS]])
    expect(d.earlies.map((e) => [e.seq, e.minute])).toEqual([[seqAt(14, 0), onTime(seqAt(14, 0)).minute]])
    expect(d.earlies[0].rows).toBe(onTime(seqAt(14, 0)).rows.size)
    expect(d.last(), 'an early file never moves the chain').toBe(seqAt(13, 59))
    expect(d.sink.frames.length, 'nor ends a frame').toBe(frames)
    expect(d.t.due, 'the frame next, at its own time').toBe(at(14, 1, 5) + 700)
    d.state.file = d.state.head = seqAt(14, 0)
    await d.run(at(14, 1, 8))
    expect(d.last()).toBe(seqAt(14, 0))
    expect(d.asked.map((a) => a.file)).toEqual(['1400.early.bin', '1400.bin'])
    expect(d.c.status().early.applied).toBe(1)
  })

  it('C2 field by field: after the early file the sink holds the very 1m bars the frame then repeats', async () => {
    const d = await device()
    d.state.early = seqAt(14, 0)
    await d.run(at(14, 1, 4))
    const want = onTime(seqAt(14, 0))
    expect(want.rows.size, 'NON-VACUITY').toBeGreaterThan(0)
    const bar = (sym) => d.sink.series(sym, '1').find((b) => b.t === want.minute * 60)
    for (const [sym, [o, h, l, c, v]] of want.rows) expect(bar(sym), sym).toMatchObject({ t: want.minute * 60, o, h, l, c, v, final: true })
    const snap = new Map([...want.rows.keys()].map((s) => [s, { ...bar(s) }]))
    const repeats = d.c.status().rollup.repeats
    d.state.file = d.state.head = seqAt(14, 0)
    await d.run(at(14, 1, 8))
    expect(d.c.status().rollup.repeats - repeats, 'every early bar repeated by the frame').toBe(want.rows.size)
    for (const [sym, b] of snap) expect(bar(sym), sym).toEqual(b)
  })

  it('E1 a head naming early_min_ms: the first ask is timed from it; an unusable one: from early_ms', async () => {
    const d = await device({ earlyMin: 1500 })
    expect(d.t.due, 'from the earliest the publisher builds it').toBe(at(14, 1, 0) + 1500 + EARLY_MARGIN_MS)
    expect(d.c.status().early).toMatchObject({ ms: EARLY_MS, fromMs: 1500 })
    d.state.early = seqAt(14, 0)
    await d.run(at(14, 1, 3))
    expect(d.asked.map((a) => [a.file, a.at])).toEqual([['1400.early.bin', at(14, 1, 0) + 1500 + EARLY_MARGIN_MS]])
    expect(d.earlies.length).toBe(1)
    for (const bad of [EARLY_MS, 4000, 0, -5, 'x', null]) {
      const b = await device({ earlyMin: bad })
      expect(b.t.due, String(bad)).toBe(at(14, 1, 0) + EARLY_MS + EARLY_MARGIN_MS)
      expect(b.c.status().early.fromMs, String(bad)).toBe(EARLY_MS)
    }
    // its own, smaller jitter (the frame's read keeps the frame's)
    const j = await device({ earlyMin: 1500, random: () => 0.999 })
    expect(j.t.due - (at(14, 1, 0) + 1500 + EARLY_MARGIN_MS)).toBe(Math.floor(0.999 * EARLY_JITTER_MS))
    expect(EARLY_JITTER_MS).toBeLessThan(TIMED_JITTER_MS)
  })

  it('E2 not there yet: asked again every EARLY_RETRY_MS, applied the moment it is out, once', async () => {
    const d = await device({ earlyMin: 1500 })
    const first = at(14, 1, 0) + 1500 + EARLY_MARGIN_MS
    d.state.earlyAt[seqAt(14, 0)] = first + 2 * EARLY_RETRY_MS + 10     // out between the third ask and the fourth
    await d.run(at(14, 1, 5))
    const early = d.asked.filter((a) => a.file === '1400.early.bin').map((a) => a.at - first)
    expect(early).toEqual([0, EARLY_RETRY_MS, 2 * EARLY_RETRY_MS, 3 * EARLY_RETRY_MS])
    expect(d.earlies.map((e) => [e.seq, e.at - first])).toEqual([[seqAt(14, 0), 3 * EARLY_RETRY_MS]])
    expect(d.c.status().early).toMatchObject({ applied: 1, misses: 0, off: false, asks: 4 })
    expect(d.t.due, 'then the frame, at its own time').toBe(at(14, 1, 5) + 700)
    d.clock.ms = at(14, 1, 4)
    d.c.wake()                                                           // a step before the frame is due (the page is visible again)
    await d.t.fire()
    expect(d.c.status().early.asks, 'applied: never asked again that minute').toBe(4)
  })

  it('E3 never out: asked until its frame is near, never past it; the frame is read at its own time; one miss', async () => {
    const d = await device()
    await d.run(at(14, 1, 5) + 600)
    const early = d.asked.map((a) => a.at - at(14, 1, 0))
    expect(d.asked.every((a) => a.file === '1400.early.bin')).toBe(true)
    expect(early[0]).toBe(EARLY_MS + EARLY_MARGIN_MS)
    expect(early.slice(1).map((x, i) => x - early[i]).every((w) => w === EARLY_RETRY_MS)).toBe(true)
    expect(early.length, 'NON-VACUITY: it was asked again').toBeGreaterThan(3)
    expect(early.at(-1) + EARLY_RETRY_MS + STEP_MIN_MS, 'the last ask leaves the frame its own time').toBeGreaterThanOrEqual(5700)
    expect(early.at(-1), '...and none later than that').toBeLessThan(5700 - STEP_MIN_MS)
    expect(d.t.due, 'the frame at 5.7 s, not a step later').toBe(at(14, 1, 5) + 700)
    expect(d.c.status().early).toMatchObject({ misses: 1, off: false, applied: 0 })
    d.state.file = d.state.head = seqAt(14, 0)
    await d.run(at(14, 1, 9))
    expect(d.last()).toBe(seqAt(14, 0))
  })

  it('E4 EARLY_MISSES_OFF minutes without one: a pause, not the day; then one ask at the old time', async () => {
    const d = await device()
    for (let m = 1; m <= EARLY_MISSES_OFF; m++) {
      d.state.file = d.state.head = seqAt(14, m - 1)
      await d.run(at(14, m, 9))
    }
    expect(d.c.status().early, 'paused').toMatchObject({ off: true, misses: 0 })
    const pausedAt = d.clock.ms
    d.asked.length = 0
    let m = EARLY_MISSES_OFF + 1
    for (; at(14, m + 1, 0) < pausedAt + EARLY_PAUSE_MS; m++) {
      d.state.file = d.state.head = seqAt(14, m - 1)
      await d.run(at(14, m, 9))
    }
    expect(d.asked.filter((a) => a.file.endsWith('.early.bin')), 'none while it is paused').toEqual([])
    expect(m, 'NON-VACUITY: minutes passed in the pause').toBeGreaterThan(EARLY_MISSES_OFF + 5)
    // the pause is over: the next minute's early file is asked ONCE, at the old time; it is not there: paused again
    d.asked.length = 0
    for (let k = 0; k < 2; k++, m++) {
      d.state.file = d.state.head = seqAt(14, m - 1)
      await d.run(at(14, m, 9))
    }
    let early = d.asked.filter((a) => a.file.endsWith('.early.bin'))
    expect(early.length, 'one probe, then paused again').toBe(1)
    expect(early[0].at % 60_000, 'at the old time').toBe(EARLY_MS + PUBLISH_MARGIN_MS)
    expect(d.c.status().early.off).toBe(true)
    // ...and once one IS there at a probe, it is asked for as before
    const again = d.clock.ms + EARLY_PAUSE_MS
    for (; at(14, m, 0) < again + 60_000; m++) {
      d.state.file = d.state.head = seqAt(14, m - 1)
      d.state.early = seqAt(14, m)
      await d.run(at(14, m, 9))
    }
    expect(d.c.status().early.off).toBe(false)
    const applied = d.c.status().early.applied
    expect(applied, 'the probe found it, and the minutes after were asked').toBeGreaterThanOrEqual(1)
    d.asked.length = 0
    d.state.file = d.state.head = seqAt(14, m - 1)
    d.state.early = seqAt(14, m)
    await d.run(at(14, m, 9))
    early = d.asked.filter((a) => a.file.endsWith('.early.bin'))
    expect(early.map((a) => a.at % 60_000), 'at the new time again').toEqual([EARLY_MS + EARLY_MARGIN_MS])
    expect(d.c.status().early.applied).toBe(applied + 1)
  })

  it('E6 there, but another minute\'s bytes: not applied, not asked again, one miss', async () => {
    const d = await device()
    d.state.early = seqAt(14, 0)
    d.state.earlyWrong = true
    await d.run(at(14, 1, 5) + 600)
    expect(d.asked.map((a) => a.file)).toEqual(['1400.early.bin'])
    expect(d.earlies).toEqual([])
    expect(d.c.status().early).toMatchObject({ applied: 0, misses: 1, asks: 1 })
    expect(d.t.due).toBe(at(14, 1, 5) + 700)
  })

  it('E7 misses in a row: a minute that had its file starts the count again', async () => {
    expect(EARLY_MISSES_OFF).toBe(3)
    const d = await device()
    const minute = async (m, early) => {
      d.state.file = d.state.head = seqAt(14, m - 1)
      if (early) d.state.earlyAt[seqAt(14, m - 1)] = 0                       // only this minute's early file is out
      await d.run(at(14, m, 9))
    }
    await minute(1, false)
    await minute(2, false)
    expect(d.c.status().early).toMatchObject({ misses: 2, off: false })
    await minute(3, true)                                                    // 14:02's early file is there
    expect(d.c.status().early).toMatchObject({ misses: 0, applied: 1, off: false })
    await minute(4, false)
    await minute(5, false)
    expect(d.c.status().early, 'two again: not three in a row').toMatchObject({ misses: 2, off: false })
    await minute(6, false)
    expect(d.c.status().early.off, 'the third in a row').toBe(true)
  })

  it('E8 the first ask follows where the file was last found, inside [the earliest, the old time]', async () => {
    expect(EARLY_ADAPT_BACK_MS).toBe(300)
    const floor = 1500 + EARLY_MARGIN_MS
    /** Minute 14:(m-1)'s early file is out `outLag` ms after 14:m:00; returns the lags its asks went at. */
    const minute = async (d, m, outLag) => {
      d.state.file = d.state.head = seqAt(14, m - 1)
      d.state.earlyAt[seqAt(14, m - 1)] = at(14, m, 0) + outLag
      d.asked.length = 0
      await d.run(at(14, m, 9))
      return d.asked.filter((a) => a.file.endsWith('.early.bin')).map((a) => a.at - at(14, m, 0))
    }
    // a file that leaves at the publisher's deadline (out ~2.9 s in): found at the fifth ask, then followed
    const d = await device({ earlyMin: 1500 })
    expect(await minute(d, 1, 2890)).toEqual([floor, floor + 250, floor + 500, floor + 750, floor + 1000])   // 1950 .. 2950
    expect(d.c.status().early.outLag).toBe(2950)
    expect(await minute(d, 2, 2890), 'a step before where it was found').toEqual([2650, 2900])
    expect(await minute(d, 3, 2890)).toEqual([2600, 2850, 3100])
    expect(await minute(d, 4, 2890)).toEqual([2800, 3050])
    // ...and walks back down a step a minute when the files come sooner again
    expect(await minute(d, 5, 2000)).toEqual([2750])
    expect(await minute(d, 6, 2000)).toEqual([2450])
    expect(await minute(d, 7, 2000)).toEqual([2150])
    expect(await minute(d, 8, 2000), 'never before the earliest it can be built').toEqual([floor, floor + 250])
    // never after the old time: a file found very late (a slow minute) does not push the next ask past early_ms + 0.7 s
    const slow = await device({ earlyMin: 1500 })
    const first = await minute(slow, 1, 4390)
    expect(first.at(-1), 'NON-VACUITY: found late').toBe(4450)
    expect((await minute(slow, 2, 0))[0]).toBe(EARLY_MS + PUBLISH_MARGIN_MS)
  })

  it('E5 a clock that stands still: the asks of one minute are bounded', async () => {
    const d = await device()
    d.clock.ms = at(14, 1, 0) + EARLY_MS + EARLY_MARGIN_MS
    for (let i = 0; i < EARLY_TRIES_MAX + 20; i++) await d.t.fire()           // (the timer fires, the clock does not move)
    expect(d.asked.filter((a) => a.file === '1400.early.bin').length).toBe(EARLY_TRIES_MAX)
    expect(d.c.status().early).toMatchObject({ misses: 1, off: false })
  })

  it('C4 CONTROL: a head without early_ms: no early file, the frame at its time as before', async () => {
    const d = await device({ early: false })
    d.state.early = seqAt(14, 5)
    expect(d.t.due).toBe(at(14, 1, 5) + 700)
    for (let m = 1; m <= 3; m++) {
      d.state.file = d.state.head = seqAt(14, m - 1)
      await d.run(at(14, m, 9))
    }
    expect(d.asked.map((a) => a.file)).toEqual(['1400.bin', '1401.bin', '1402.bin'])
    expect(d.earlies).toEqual([])
  })

  it('C5 one minute behind: the frame, never an early file', async () => {
    const d = await device()
    d.state.early = seqAt(14, 1)
    d.state.file = d.state.head = seqAt(14, 0)
    d.clock.ms = at(14, 2, 3) + 700                      // 14:00's frame is due and not applied: 14:01's early is not taken
    await d.t.fire()
    expect(d.asked.map((a) => a.file)).toEqual(['1400.bin'])
    expect(d.earlies).toEqual([])
  })
})
