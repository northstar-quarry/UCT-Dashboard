// @vitest-environment node
// A REPAIRED HOLE IS TAKEN (2026-12-09; consumer.js header, api/services/minute_frame_publisher.py "THE PUBLISHER
// REPAIRS ITS OWN HOLE"). A gap the publisher has (not-published, incomplete) used to last the day. The publisher now
// repairs it into today.bin and declares it in head.json (`repaired_at_ms`, `unproven`); a device holding such a gap
// reads the head and, only when the repair covers ALL of it, tells the sink, and the device store re-syncs through
// today.bin, so its overlay is whole again (gapRth lifts).
//   P1 a head that does not declare a repair, still names the gap unproven, or whose today.bin stops short of it: nothing
//   P2 a head that declares the repair of every gap held: told once, with the gaps
//   P3 incomplete frames count; a gap the DEVICE caused (not-received) never reads the head for a repair
//   P4 tailOnly never reads the head
//   P5 end to end with the device store's feed and overlay: the hole makes gapRth, the declared repair lifts it, and
//      the overlay then holds exactly what a device live all day holds
//   P6 the device store's re-sync for a repair is bounded per repair (twice at most, RESYNC_MIN_MS apart)
import { describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import { crc32, hhmmOfSeq, decodeFrame, FLAG_INCOMPLETE } from './codec'
import { createMinuteFrameConsumer, DEFAULT_BASE } from './consumer'
import { createMemorySink } from './memorySink'
import { createLiveFeed, RESYNC_MIN_MS } from '../../data/deviceStore/liveFeed'
import { createLiveOverlay } from '../../data/deviceStore/live'

const DAY = '2026-11-18'
const raw = new Uint8Array(fs.readFileSync(new URL('../../../../tests/fixtures/minute_frames/day_regular.today.bin', import.meta.url)))
const u32 = (b, p) => (b[p] | (b[p + 1] << 8) | (b[p + 2] << 16)) + b[p + 3] * 16777216
const putU32 = (b, p, v) => { b[p] = v & 255; b[p + 1] = (v >>> 8) & 255; b[p + 2] = (v >>> 16) & 255; b[p + 3] = (v >>> 24) & 255 }
const FRAMES = (() => {
  const out = []
  let pos = 16
  while (pos < raw.length - 12) { const len = u32(raw, pos); out.push(raw.slice(pos + 4, pos + 4 + len)); pos += 4 + len }
  return out
})()
function rewrite(frame, { prevSeq, incomplete } = {}) {
  const f = frame.slice()
  if (prevSeq != null) putU32(f, 16, prevSeq)
  if (incomplete) f[5] |= FLAG_INCOMPLETE
  putU32(f, f.length - 4, crc32(f, 0, f.length - 4))
  return f
}
function todayOf(frames) {
  const body = frames.reduce((n, f) => n + 4 + f.length, 0)
  const out = new Uint8Array(16 + body + 12)
  out.set(raw.subarray(0, 16))
  let pos = 16
  for (const f of frames) { putU32(out, pos, f.length); out.set(f, pos + 4); pos += 4 + f.length }
  putU32(out, pos, frames.length)
  putU32(out, pos + 4, decodeFrame(frames[frames.length - 1]).seq)
  putU32(out, pos + 8, crc32(out, 0, pos + 8))
  return out
}
const at = (hh, mm, ss = 0) => Date.UTC(2026, 10, 18, hh + 5, mm, ss)

/** The publisher's hole: 595-596 never published, 597 links past them. */
const HOLED = (() => { const f = FRAMES.slice(); f[597] = rewrite(FRAMES[597], { prevSeq: 594 }); return f })()

/** An edge whose state the test changes: `st.head` (head.json), `st.today` (frames in today.bin), `st.files`
 *  (seq -> bytes of the minute files out). */
function edge(st) {
  const asked = []
  const fetchImpl = async (url) => {
    asked.push(url)
    const file = url.slice(DEFAULT_BASE.length + 1).split('/')[1]
    const no = () => new Response('{}', { status: 404 })
    if (file === 'head.json') return st.head ? new Response(JSON.stringify(st.head)) : no()
    if (file === 'today.bin') return st.today ? new Response(todayOf(st.today)) : no()
    const seq = FRAMES.findIndex((_, s) => `${hhmmOfSeq(s)}.bin` === file)
    return st.files[seq] ? new Response(st.files[seq]) : no()
  }
  return { fetchImpl, asked }
}
const filesOf = (frames, through, missing = []) =>
  Object.fromEntries(frames.slice(0, through + 1).map((f, s) => [s, f]).filter(([s]) => !missing.includes(Number(s))))

function device(st, extra = {}) {
  const sink = createMemorySink()
  sink.repaired = vi.fn()
  const clock = { ms: at(14, 0, 8) }
  const e = edge(st)
  const c = createMinuteFrameConsumer({
    sink, fetchImpl: e.fetchImpl, now: () => clock.ms, isVisible: () => true,
    setTimer: () => 0, clearTimer: () => {}, random: () => 0, repairCheckMs: 0, ...extra,
  })
  return { sink, c, clock, e }
}

/** A device live through 594, then the hole: it catches up 595..599 from the minute files. */
async function holed(st, frames = HOLED, missing = [595, 596]) {
  Object.assign(st, { head: { day: 20261118, seq: 599, today_seq: 594 }, files: filesOf(frames, 599, missing) })
  const d = device(st)
  for (let s = 0; s <= 594; s++) d.c.applyFrame(decodeFrame(FRAMES[s]))
  await d.c.syncNow()
  return d
}

describe('a device holding a publisher gap takes its declared repair', () => {
  it('P1 no repair declared, still unproven, or today.bin short of the gap: nothing', async () => {
    const st = {}
    const d = await holed(st)
    expect(d.c.status().gaps.map((g) => g.reason)).toEqual(['not-published'])
    for (const head of [
      { day: 20261118, seq: 600, today_seq: 600 },                                          // an older publisher
      { day: 20261118, seq: 600, today_seq: 600, repaired_at_ms: null, unproven: [[595, 596]] },
      { day: 20261118, seq: 600, today_seq: 600, repaired_at_ms: 5, unproven: [[596, 596]] }, // half of it still open
      { day: 20261118, seq: 600, today_seq: 595, repaired_at_ms: 5, unproven: [] },           // not rolled past it
      { day: 20261117, seq: 600, today_seq: 600, repaired_at_ms: 5, unproven: [] },           // another day's head
      { day: 20261118, seq: 600, today_seq: 600, repaired_at_ms: 5, unproven: 'all' },
    ]) {
      st.head = head
      st.files[600] = FRAMES[600]
      d.clock.ms += 60_000
      await d.c._step()
    }
    expect(d.sink.repaired).not.toHaveBeenCalled()
    expect(d.e.asked.filter((u) => u.endsWith('head.json')).length).toBeGreaterThanOrEqual(7)   // each was read
  })

  it('P2 a head that declares the repair of every gap held: told once, with the gaps', async () => {
    const st = {}
    const d = await holed(st)
    st.head = { day: 20261118, seq: 600, today_seq: 600, repaired_at_ms: 1_796_830_000_000, unproven: [[700, 702]] }
    d.clock.ms = at(14, 1, 8)
    expect(await d.c._step()).toEqual({ current: true, repaired: true })
    expect(d.sink.repaired).toHaveBeenCalledTimes(1)
    expect(d.sink.repaired).toHaveBeenCalledWith({ day: DAY, repairedAt: 1_796_830_000_000, todaySeq: 600,
      gaps: [{ fromSeq: 595, toSeq: 596 }] })
  })

  it('P3 an incomplete frame counts; a gap the device caused never reads the head for a repair', async () => {
    const frames = FRAMES.slice()
    frames[598] = rewrite(FRAMES[598], { incomplete: true })
    const st = {}
    const d = await holed(st, frames, [])
    expect(d.c.status().gaps.map((g) => [g.fromSeq, g.reason])).toEqual([[598, 'incomplete']])
    st.head = { day: 20261118, seq: 600, today_seq: 600, repaired_at_ms: 9, unproven: [] }
    st.files[600] = FRAMES[600]
    d.clock.ms = at(14, 1, 8)
    await d.c._step()
    expect(d.sink.repaired).toHaveBeenCalledTimes(1)

    const st2 = {}
    const d2 = await holed(st2, FRAMES, [596])                       // 597 links to 596: not-received
    expect(d2.c.status().gaps.map((g) => g.reason)).toEqual(['not-received'])
    st2.files[600] = FRAMES[600]
    d2.e.asked.length = 0
    d2.clock.ms = at(14, 1, 8)
    await d2.c._step()
    expect(d2.e.asked.some((u) => u.endsWith('head.json'))).toBe(false)
  })

  it('P4 tailOnly never reads the head', async () => {
    const st = { head: { day: 20261118, seq: 599, today_seq: 599, repaired_at_ms: 9, unproven: [] }, files: filesOf(HOLED, 600, [595, 596]) }
    const d = device(st, { tailOnly: true })
    for (let s = 0; s <= 594; s++) d.c.applyFrame(decodeFrame(FRAMES[s]))
    d.c.applyFrame(decodeFrame(HOLED[597]))
    d.clock.ms = at(13, 59, 8)
    await d.c._step()
    expect(d.e.asked.some((u) => u.endsWith('head.json'))).toBe(false)
    expect(d.sink.repaired).not.toHaveBeenCalled()
  })
})

describe('end to end: the device store feed and overlay', () => {
  const flush = () => new Promise((r) => setTimeout(r, 0))

  function rig(st) {
    const clock = { ms: at(14, 0, 8) }
    const timers = []
    const e = edge(st)
    const overlay = createLiveOverlay()
    const feed = createLiveFeed({
      overlay, now: () => clock.ms,
      consumerOpts: { fetchImpl: e.fetchImpl, setTimer: (fn) => { timers.push(fn); return timers.length },
        clearTimer: () => {}, random: () => 0, repairCheckMs: 0 },
    })
    /** One round: the ticks due now (each schedules its next one, kept for the next round). */
    const round = async () => { for (const fn of timers.splice(0)) { await fn(); await flush() } }
    return { clock, overlay, feed, round, e }
  }
  const view = (o) => { const s = o.state(); return { day: s.day, lastMinute: s.lastMinute, gapRth: s.gapRth, gapAny: s.gapAny, series: s.series } }

  it('P5 the hole sets gapRth; the declared repair lifts it, and the overlay is what a live device holds', async () => {
    const st = { head: { day: 20261118, seq: 599, today_seq: 594 }, today: FRAMES.slice(0, 595), files: filesOf(HOLED, 599, [595, 596]) }
    const r = rig(st)
    r.feed.visible(true)
    await r.feed.start()
    await r.round()
    expect(r.overlay.state().gapRth).toBe(true)
    expect(r.feed.status().consumer.gaps.map((g) => g.reason)).toEqual(['not-published'])

    // the publisher repaired 595-596 into today.bin (the chain whole) and rolled it with 14:00's frame
    Object.assign(st, { head: { day: 20261118, seq: 600, today_seq: 600, repaired_at_ms: 77, unproven: [] },
      today: FRAMES.slice(0, 601) })
    st.files[600] = FRAMES[600]
    r.clock.ms = at(14, 1, 8)
    r.feed.visible(true)
    await r.round()                                   // the step reads the head: the feed re-syncs
    expect(r.feed.status().resyncs.reasons).toEqual(['repair'])
    await r.round()                                   // the new consumer replays the repaired today.bin
    expect(r.feed.status().consumer.gaps).toEqual([])
    expect(r.overlay.state().gapRth).toBe(false)

    const ref = rig({ head: { day: 20261118, seq: 600, today_seq: 600 }, today: FRAMES.slice(0, 601), files: {} })
    ref.clock.ms = at(14, 1, 8)
    ref.feed.visible(true)
    await ref.feed.start()
    await ref.round()
    expect(view(r.overlay)).toEqual(view(ref.overlay))
    expect(view(r.overlay).series).toBeGreaterThan(0)
  })
})

describe('the device store re-sync for a repair is bounded', () => {
  it('P6 at most twice per declared repair, RESYNC_MIN_MS apart; a new repair is taken again', async () => {
    const made = []
    const load = async () => ({
      createMinuteFrameConsumer: (opts) => { const c = { opts, start: vi.fn(), stop: vi.fn(), syncNow: vi.fn(async () => ({})), status: () => ({}) }; made.push(c); return c },
    })
    const clock = { ms: at(14, 0, 0) }
    const overlay = { sink: { upsert() {}, stale() {}, reset() {}, gap() {}, daily() {}, frameDone() {} }, clear: vi.fn(), state: () => ({}) }
    const feed = createLiveFeed({ overlay, load, now: () => clock.ms })
    await feed.start()
    const say = async (repairedAt) => { made.at(-1).opts.sink.repaired({ day: DAY, repairedAt }); await new Promise((r) => setTimeout(r, 0)) }
    await say(1)
    expect(made.length).toBe(2)
    await say(1)                                       // at once again: not before RESYNC_MIN_MS
    expect(made.length).toBe(2)
    clock.ms += RESYNC_MIN_MS
    await say(1)
    expect(made.length).toBe(3)
    clock.ms += RESYNC_MIN_MS
    await say(1)                                       // a third time for the same repair: never
    expect(made.length).toBe(3)
    await say(2)                                       // a new repair
    expect(made.length).toBe(4)
    await say(Number.NaN)
    expect(made.length).toBe(4)
    expect(feed.status().resyncs.reasons).toEqual(['repair', 'repair', 'repair'])
  })
})
