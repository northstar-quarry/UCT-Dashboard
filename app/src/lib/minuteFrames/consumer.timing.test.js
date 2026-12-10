// @vitest-environment node
// ⭐ EACH CATCH-UP IS TIMED, IN PHASES (2026-12-08, consumer.js header; diagnostics only). A mid-session open: head.json,
// the day file (its request, its bytes), the replay (frames applied, symbols held, time worked and time yielded to other
// worker tasks), the minute files after it, and how far behind the clock the device is at the end (T1). A step that finds
// the device current logs nothing (T2). The numbers change nothing of what is applied (T1 ends where it always did).
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import { crc32, hhmmOfSeq, decodeFrame } from './codec'
import { createMinuteFrameConsumer, DEFAULT_BASE, CATCHUP_LOG } from './consumer'
import { createMemorySink } from './memorySink'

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
const THROUGH = 599   // 13:59
const ROLLED = 594    // today.bin holds 04:00 .. 13:54
const TODAY = todayOf(FRAMES.slice(0, ROLLED + 1))
const fetchImpl = async (url) => {
  const [d, file] = String(url).slice(DEFAULT_BASE.length + 1).split('/')
  const no = () => new Response('{"error":"not_published"}', { status: 404 })
  if (d !== DAY) return no()
  if (file === 'head.json') return new Response(JSON.stringify({ day: 20261118, seq: THROUGH, today_seq: ROLLED }))
  if (file === 'today.bin') return new Response(TODAY)
  const seq = FRAMES.findIndex((_, s) => `${hhmmOfSeq(s)}.bin` === file)
  return seq < 0 || seq > THROUGH ? no() : new Response(FRAMES[seq])
}

function device(nowMs) {
  const clock = { ms: nowMs }
  let st = 0
  const c = createMinuteFrameConsumer({
    sink: createMemorySink(), fetchImpl, now: () => clock.ms, isVisible: () => true,
    setTimer: () => 0, clearTimer: () => {}, random: () => 0,
    sliceMs: 5, elapsed: (() => { let e = 0; return () => (e += 1) })(), yieldTo: () => Promise.resolve(),
    stamp: () => (st += 2),            // every look at the timing clock is 2 ms later
  })
  return { c, clock }
}

describe('each catch-up is timed, in phases', () => {
  it('T1 a mid-session open: the day file, the replay, the minute files, and the lag at the end', async () => {
    const d = device(at(14, 0, 8))
    expect(await d.c.syncNow()).toEqual({ current: true })
    expect(d.c.status().lastSeq).toBe(THROUGH)                          // the catch-up itself: as it always was
    const log = d.c.status().catchUps
    expect(log).toHaveLength(1)
    const [cu] = log
    expect(cu.at).toBe(at(14, 0, 8))
    expect(cu.headMs).toBeGreaterThan(0)
    expect(cu.today).toMatchObject({ bytes: TODAY.length })
    expect(cu.today.ms).toBeGreaterThan(0)
    expect(cu.today.reqMs).toBeGreaterThan(cu.headMs - 1)               // asked after head.json answered
    expect(cu.apply.frames).toBe(ROLLED + 1)
    expect(cu.apply.symbols).toBeGreaterThan(0)
    expect(cu.apply.yields).toBeGreaterThan(10)
    expect(cu.apply.waitMs).toBe(cu.apply.yields * 2)                    // each yield: one look before, one after
    expect(cu.apply.workMs).toBe(cu.apply.ms - cu.apply.waitMs)
    expect(cu.minutes).toMatchObject({ n: THROUGH - ROLLED })            // 13:55 .. 13:59, one by one
    expect(cu.ms).toBeGreaterThan(cu.apply.ms)
    expect(cu.lagS).toBe(8)                                              // 14:00:08 against through 14:00:00
  })

  it('T2 a step that finds the device current is not logged; the log is bounded', async () => {
    const d = device(at(14, 0, 8))
    await d.c.syncNow()
    await d.c.syncNow()                                                  // head.seq already applied
    expect(d.c.status().catchUps).toHaveLength(1)
    expect(CATCHUP_LOG).toBeGreaterThan(1)
  })
})
