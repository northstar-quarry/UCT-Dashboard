// @vitest-environment node
// ⭐ THE EARLY FILE (consumer.js header, 2026-12-15). The frame of a minute comes the publisher's grace (5 s) after it, and
// the device applied it ~6-7 s after the boundary (the rig, 12-14/12-15). A head naming `early_ms` has the consumer read the
// minute's early file `early_ms` + PUBLISH_MARGIN_MS after its end and apply it as the frame's own minute; the frame then
// comes as before and is the only one that moves the chain.
//   C1 (red first) the early file is read when it is due (2.5 s + 0.7 s), applied, and the sink is told; the frame follows
//      at 5.7 s and is the only thing that moves lastSeq
//   C2 (red first) field by field: the sink holds, after the early file, exactly the 1m bars the frame then repeats
//   C3 once a minute: an early file not there is not asked again that minute; EARLY_MISSES_OFF in a row and none is asked
//   C4 CONTROL: a head without `early_ms` (an older publisher): no early file is ever asked, the timing is as before
//   C5 a device one minute behind takes the frame, never the early file
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import { hhmmOfSeq, todayFrames, KIND_ONTIME } from './codec'
import { createMinuteFrameConsumer, DEFAULT_BASE, PUBLISH_MARGIN_MS, EARLY_MISSES_OFF } from './consumer'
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
 *  `state.early` (the frame's own bytes stand in for it: the same encoder, the reader takes only what it may), and whose
 *  head names `early_ms` unless `early: false`. */
async function device({ early = true } = {}) {
  const state = { file: seqAt(13, 59), head: seqAt(13, 59), early: null }
  const asked = []
  const clock = { ms: at(14, 0, 8) }
  const t = { fire: null, due: 0 }
  const fetchImpl = async (url) => {
    const file = String(url).slice(DEFAULT_BASE.length + 1).split('/')[1]
    asked.push({ file, at: clock.ms })
    if (file === 'head.json') {
      return new Response(JSON.stringify({ day: 20261118, seq: state.head, today_seq: null, grace_ms: 5000, ...(early ? { early_ms: EARLY_MS } : {}) }))
    }
    const m = /^(\d{4})(\.early)?\.bin$/.exec(file)
    const seq = m ? FRAMES.findIndex((_, s) => hhmmOfSeq(s) === m[1]) : -1
    const out = m?.[2] ? seq >= 0 && state.early != null && seq <= state.early : seq >= 0 && seq <= state.file
    return out ? new Response(FRAMES[seq]) : new Response('{}', { status: 404 })
  }
  const sink = createMemorySink()
  const earlies = []
  sink.early = (info) => earlies.push({ ...info, at: clock.ms })
  const c = createMinuteFrameConsumer({
    sink, fetchImpl, now: () => clock.ms, isVisible: () => true, random: () => 0,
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
    expect(d.t.due, 'the early file of 14:00 is due first').toBe(at(14, 1, 0) + EARLY_MS + PUBLISH_MARGIN_MS)
    d.state.early = seqAt(14, 0)
    const frames = d.sink.frames.length
    await d.run(at(14, 1, 4))
    expect(d.asked.map((a) => [a.file, a.at])).toEqual([['1400.early.bin', at(14, 1, 0) + EARLY_MS + PUBLISH_MARGIN_MS]])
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

  it('C3 once a minute; EARLY_MISSES_OFF in a row and none is asked any more', async () => {
    const d = await device()
    for (let m = 1; m <= EARLY_MISSES_OFF + 2; m++) {
      d.state.file = d.state.head = seqAt(14, m - 1)
      await d.run(at(14, m, 9))
    }
    const early = d.asked.filter((a) => a.file.endsWith('.early.bin'))
    expect(early.length).toBe(EARLY_MISSES_OFF)
    expect(new Set(early.map((a) => a.file)).size, 'never twice for one minute').toBe(EARLY_MISSES_OFF)
    expect(d.last()).toBe(seqAt(14, EARLY_MISSES_OFF + 1))
    expect(d.c.status().early.off).toBe(true)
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
