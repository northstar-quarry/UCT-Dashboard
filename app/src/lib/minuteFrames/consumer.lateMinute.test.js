// @vitest-environment node
// ⛔⛔ A MINUTE IS NEVER SKIPPED (2026-12-10, consumer.js header). In market hours the device's copies ran a whole minute
// late for minutes at a time, and the switches in them missed.
//   L1 (red first) a read whose clock moved back a moment finds nothing due: it looks again when the file is, not a minute on
//   L2 (red first) one minute behind, and the head (published after the minute file) still names the minute before: the
//      file due is taken by name, so the device is current again in that one step
//   L3 (red first) ...and one not out yet is asked again in a second, not a minute
//   L4 the bound: a minute that never comes is asked for LATE_TRIES times, further and further apart, then left to the next
//      minute's read; a publisher that stays stopped costs one head.json a minute, and the minute it starts again is taken
//   L6 (red first) a clock that stands still just short of a due minute: one look a second, never several
//   L7 (red first) a minute was skipped and the head does not name the new one yet: the head is read again in 2 s
//   L5 CONTROL: a device that is current reads one file a minute, and no head
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import { hhmmOfSeq } from './codec'
import { createMinuteFrameConsumer, DEFAULT_BASE, LATE_TRIES, LATE_WAIT_MAX_MS, FIRST_RETRY_MS, STEP_MIN_MS, RETRY_MS } from './consumer'
import { createMemorySink } from './memorySink'

const raw = new Uint8Array(fs.readFileSync(new URL('../../../../tests/fixtures/minute_frames/day_regular.today.bin', import.meta.url)))
const u32 = (b, p) => (b[p] | (b[p + 1] << 8) | (b[p + 2] << 16)) + b[p + 3] * 16777216
const FRAMES = []
for (let pos = 16; pos < raw.length - 12;) { const len = u32(raw, pos); FRAMES.push(raw.slice(pos + 4, pos + 4 + len)); pos += 4 + len }
const at = (hh, mm, ss = 0) => Date.UTC(2026, 10, 18, hh + 5, mm, ss)
const seqAt = (hh, mm) => (hh - 4) * 60 + mm            // the minute that STARTS then

/** A device that opened at 14:00:08 (its newest minute 13:59), on an edge whose newest file is `state.file` and whose
 *  head names `state.head`. `run(ms)`: the clock and its timer, until `ms`. */
async function device() {
  const state = { file: seqAt(13, 59), head: seqAt(13, 59) }
  const asked = []
  const clock = { ms: at(14, 0, 8) }
  const t = { fire: null, due: 0 }
  const fetchImpl = async (url) => {
    const file = String(url).slice(DEFAULT_BASE.length + 1).split('/')[1]
    asked.push({ file, at: clock.ms })
    if (file === 'head.json') return new Response(JSON.stringify({ day: 20261118, seq: state.head, today_seq: null, grace_ms: 5000 }))
    const seq = FRAMES.findIndex((_, s) => `${hhmmOfSeq(s)}.bin` === file)
    return seq < 0 || seq > state.file || seq === state.missing ? new Response('{}', { status: 404 }) : new Response(FRAMES[seq])
  }
  const c = createMinuteFrameConsumer({
    sink: createMemorySink(), fetchImpl, now: () => clock.ms, isVisible: () => true, random: () => 0,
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
  return { c, state, asked, clock, t, run, last: () => c.status().lastSeq }
}

describe('a minute is never skipped', () => {
  it('L1 the clock moved back 0.1 s while the read was waiting: the file is read when it is due, a moment later', async () => {
    const d = await device()
    expect(d.t.due).toBe(at(14, 1, 5) + 700)
    d.state.file = d.state.head = seqAt(14, 0)
    d.clock.ms = at(14, 1, 5) + 600
    await d.t.fire()
    expect(d.last(), 'NON-VACUITY: nothing was due yet').toBe(seqAt(13, 59))
    await d.run(at(14, 1, 8))
    expect(d.last(), 'the minute was skipped').toBe(seqAt(14, 0))
  })

  it('L6 the clock stands still 0.1 s short of a due minute: it looks once a second', async () => {
    const d = await device()
    d.clock.ms = at(14, 1, 5) + 600
    for (let i = 0; i < 5; i++) {
      await d.t.fire()
      expect(d.t.due - d.clock.ms).toBe(STEP_MIN_MS)
    }
  })

  it('L7 14:00 was never published, 14:01 is out and the head does not name it yet: read again in 2 s', async () => {
    const d = await device()
    d.state.missing = seqAt(14, 0)
    d.state.file = seqAt(14, 1)
    d.clock.ms = at(14, 2, 5) + 700
    await d.t.fire()
    expect(d.last(), 'NON-VACUITY: the head named nothing new').toBe(seqAt(13, 59))
    expect(d.t.due - d.clock.ms).toBe(RETRY_MS)
    d.state.head = seqAt(14, 1)
    await d.run(at(14, 2, 8))
    expect(d.last()).toBe(seqAt(14, 1))
  })

  it('L2 one minute behind and the head still names the one before: current again in one step', async () => {
    const d = await device()
    d.clock.ms = at(14, 2, 5) + 700                       // 14:01 is due; this device missed 14:00
    d.state.file = seqAt(14, 1)
    d.state.head = seqAt(14, 0)                           // the head comes last
    const gaps = d.c.status().gaps.length
    await d.t.fire()
    expect(d.last()).toBe(seqAt(14, 1))
    expect(d.c.status().gaps.length, 'no hole').toBe(gaps)
    expect(d.t.due).toBe(at(14, 3, 5) + 700)
  })

  it('L3 ...and that file is not out yet: asked again in a second', async () => {
    const d = await device()
    d.clock.ms = at(14, 2, 5) + 700
    d.state.file = d.state.head = seqAt(14, 0)
    await d.t.fire()
    expect(d.last()).toBe(seqAt(14, 0))
    expect(d.t.due - d.clock.ms).toBe(FIRST_RETRY_MS)
    d.state.file = seqAt(14, 1)
    await d.run(at(14, 2, 7))
    expect(d.last()).toBe(seqAt(14, 1))
  })

  it('L4 the publisher stops for ten minutes: a few asks, then one head a minute; back, it is current in its first minute', async () => {
    const d = await device()
    await d.run(at(14, 2, 5))
    const first = d.asked.map((a) => a.at)
    expect(d.asked.every((a) => a.file === '1400.bin')).toBe(true)
    expect(first.length).toBe(1 + LATE_TRIES)
    const waits = first.slice(1).map((x, i) => x - first[i])
    expect(waits, 'further and further apart').toEqual([...waits].sort((a, b) => a - b))
    expect(Math.max(...waits)).toBeLessThanOrEqual(LATE_WAIT_MAX_MS)
    d.asked.length = 0
    await d.run(at(14, 11, 0))
    // (14:02, two behind: the head again a few times, as for any minute; from 14:03, one a minute)
    const heads = d.asked.filter((a) => a.at >= at(14, 3, 0))
    expect(d.asked.every((a) => a.file === 'head.json')).toBe(true)
    expect(d.asked.length - heads.length).toBe(1 + LATE_TRIES)
    expect(heads.length, 'one head a minute').toBe(8)
    d.state.file = d.state.head = seqAt(14, 10)
    await d.run(at(14, 11, 10))
    expect(d.last()).toBe(seqAt(14, 10))
  })

  it('L5 CONTROL: current, it reads one file a minute', async () => {
    const d = await device()
    for (let m = 1; m <= 5; m++) {
      d.state.file = d.state.head = seqAt(14, m - 1)
      await d.run(at(14, m, 30))
    }
    expect(d.asked.map((a) => a.file)).toEqual(['1400.bin', '1401.bin', '1402.bin', '1403.bin', '1404.bin'])
    expect(d.last()).toBe(seqAt(14, 4))
  })
})
