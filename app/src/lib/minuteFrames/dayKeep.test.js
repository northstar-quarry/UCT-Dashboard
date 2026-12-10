// @vitest-environment node
// TODAY'S FRAMES KEPT ACROSS A PAGE RELOAD (2026-12-10, dayKeep.js). The publisher's real frames for two sessions (an
// ordinary day; one with the server's day rows, a publisher restart and so a hole), a fake edge, a memory disk.
//   K1 (red first) a reload asks for the minutes since, never the day file, and ends where a first load of the day ends
//   K2 the same from a file cut anywhere: at any frame, inside one, or with a byte of one changed
//   K3 another day's file is never read, and is emptied
//   K4 a repair of the day since it was kept: never read; the same repair: read
//   K5 only a frame that links to the last one kept is taken; what does not empties it
//   K6 a frame this decoder cannot read is the publisher's: the gap it always was, and the reading goes on
//   K7 a write that fails or falls short, a busy file, no room: nothing kept, and the load is as it was before
//   K8 the read gives the thread back; a replayed frame never says it is in the browser's cache as its own file
//   K9 a hole the kept frames hold is answered by the head of that same load
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import { crc32, hhmmOfSeq, decodeFrame, NO_SEQ } from './codec'
import { createMinuteFrameConsumer, DEFAULT_BASE } from './consumer'
import { createMemorySink } from './memorySink'
import { createDayKeep, KEEP_FILE, KEEP_HEAD } from './dayKeep'
import { memoryIO } from '../../data/deviceStore/io'

const u32 = (b, p) => (b[p] | (b[p + 1] << 8) | (b[p + 2] << 16)) + b[p + 3] * 16777216
const putU32 = (b, p, v) => { b[p] = v & 255; b[p + 1] = (v >>> 8) & 255; b[p + 2] = (v >>> 16) & 255; b[p + 3] = (v >>> 24) & 255 }

/** A day as published: its container's head, and seq -> raw frame. */
function dayOf(file, iso) {
  const raw = new Uint8Array(fs.readFileSync(new URL(`../../../../tests/fixtures/minute_frames/${file}`, import.meta.url)))
  const frames = new Map()
  for (let pos = 16; pos < raw.length - 12;) {
    const len = u32(raw, pos)
    const bytes = raw.slice(pos + 4, pos + 4 + len)
    frames.set(u32(bytes, 12), bytes)
    pos += 4 + len
  }
  return { iso, head: raw.subarray(0, 16), frames, seqs: [...frames.keys()].sort((a, b) => a - b) }
}
const REGULAR = dayOf('day_regular.today.bin', '2026-11-18')
const DAILY = dayOf('day_daily.today.bin', '2026-11-19')
const dayNum = (iso) => Number(iso.replaceAll('-', ''))

function recrc(f) { putU32(f, f.length - 4, crc32(f, 0, f.length - 4)); return f }
/** A frame with a bit no decoder knows: what a newer publisher writes. */
const future = (bytes) => { const f = bytes.slice(); f[5] |= 0x20; return recrc(f) }
const linked = (bytes, prevSeq) => { const f = bytes.slice(); putU32(f, 16, prevSeq); return recrc(f) }

/** today.bin of `day` through `upTo`. */
function todayBin(day, upTo, frames = day.frames) {
  const list = day.seqs.filter((s) => s <= upTo && frames.has(s)).map((s) => frames.get(s))
  const out = new Uint8Array(16 + list.reduce((n, f) => n + 4 + f.length, 0) + 12)
  out.set(day.head)
  let pos = 16
  for (const f of list) { putU32(out, pos, f.length); out.set(f, pos + 4); pos += 4 + f.length }
  putU32(out, pos, list.length)
  putU32(out, pos + 4, day.seqs.filter((s) => s <= upTo).at(-1))
  putU32(out, pos + 8, crc32(out, 0, pos + 8))
  return out
}
const startMs = (day) => Date.UTC(+day.iso.slice(0, 4), +day.iso.slice(5, 7) - 1, +day.iso.slice(8, 10), 9)   // 04:00 EST
const closedAt = (day, seq) => startMs(day) + (seq + 1) * 60_000 + 8000   // 8 s after that minute ended

/** One page load: a consumer over `disk` (null: nothing kept) at the moment minute `through` is out. */
async function load(day, through, { disk = null, frames = day.frames, head = {}, rolled = through - (through % 5), keepOpts = {}, ...extra } = {}) {
  const asked = []
  const fetchImpl = async (url) => {
    const [d, file] = url.slice(DEFAULT_BASE.length + 1).split('/')
    asked.push(file)
    const no = () => new Response('{}', { status: 404 })
    if (d !== day.iso) return no()
    if (file === 'head.json') return new Response(JSON.stringify({ day: dayNum(day.iso), seq: through, today_seq: rolled, ...head }))
    if (file === 'today.bin') return new Response(todayBin(day, rolled, frames))
    const seq = day.seqs.find((s) => `${hhmmOfSeq(s)}.bin` === file)
    return seq == null || seq > through || !frames.has(seq) ? no() : new Response(frames.get(seq))
  }
  const mem = createMemorySink()
  const daily = [], repairs = []
  const sink = { ...mem, daily: (i) => daily.push(i), repaired: (i) => repairs.push(i) }
  const keep = disk ? createDayKeep({ io: disk, yieldTo: () => Promise.resolve(), ...keepOpts }) : null
  const clock = { ms: closedAt(day, through) }
  const c = createMinuteFrameConsumer({ sink, fetchImpl, keep, now: () => clock.ms, isVisible: () => true,
    setTimer: () => 0, clearTimer: () => {}, random: () => 0, yieldTo: () => Promise.resolve(), ...extra })
  await c.syncNow()
  const st = c.status()
  return { c, keep, clock, asked, st, frames: mem.frames, repairs,
    /** everything a chart could be shown: every ticker's bars, how far, the holes, the server's day rows and their trust */
    state: { bars: Object.fromEntries(mem.keys().sort().map((k) => [k, mem.series(...k.split('|'))])), through: st.lastMinute, seq: st.lastSeq,
      gaps: st.gaps, dailyOk: mem.frames.at(-1)?.dailyOk, rows: Object.fromEntries(daily.flatMap((i) => i.rows.map((r) => [r.sym, r]))) },
    close() { c.stop(); keep?.close() } }
}
const fileOf = (disk) => { const f = disk.files.get(KEEP_FILE); return f ? f.buf.subarray(0, f.size) : null }
const bins = (r) => r.asked.filter((f) => f.endsWith('.bin'))
/** The disk one load through `seq` leaves. */
async function keptThrough(day, seq, opts = {}) {
  const disk = memoryIO()
  const r = await load(day, seq, { disk, ...opts })
  r.close()
  return { disk, r }
}

describe('today kept across a reload', () => {
  it('K1 a reload asks for the minutes since, never the day file, and ends where a first load ends', async () => {
    const { disk, r: first } = await keptThrough(REGULAR, 591)
    expect(bins(first)[0], 'NON-VACUITY: the first load reads the day').toBe('today.bin')
    const fresh = await load(REGULAR, 599)
    expect(fresh.state.seq).toBe(599)
    const again = await load(REGULAR, 599, { disk })
    expect(bins(again)).toEqual([592, 593, 594, 595, 596, 597, 598, 599].map((s) => `${hhmmOfSeq(s)}.bin`))
    expect(again.state).toEqual(fresh.state)
    const cu = again.st.catchUps.at(-1)
    expect(cu.kept).toEqual({ ms: expect.any(Number), bytes: expect.any(Number), frames: 592 })
    expect(cu.kept.bytes).toBeGreaterThan(10_000)
    expect(cu.today).toBe(null)
    again.close()
    // ...and the frames of that load were added: a third asks for less still
    const third = await load(REGULAR, 600, { disk })
    expect(bins(third)).toEqual([`${hhmmOfSeq(600)}.bin`])
    expect(third.state).toEqual((await load(REGULAR, 600)).state)
  })

  for (const [name, day, through] of [['an ordinary day', REGULAR, 599], ['a day with the server day rows and a hole', DAILY, DAILY.seqs.at(-1)]]) {
    it(`K2 cut anywhere, ${name}: the same as a first load of the day`, async () => {
      const fresh = await load(day, through)
      expect(Object.keys(fresh.state.bars).length, 'NON-VACUITY').toBeGreaterThan(5)
      const { disk } = await keptThrough(day, through)
      const whole = fileOf(disk).slice()
      const ends = []
      for (let pos = KEEP_HEAD; pos < whole.length;) { pos += 4 + u32(whole, pos); ends.push(pos) }
      expect(ends.length, 'NON-VACUITY: every frame was kept').toBe(day.seqs.filter((s) => s <= through).length)
      const cuts = [0, 1, 2, 10, ...[0.2, 0.4, 0.55, 0.7, 0.8, 0.9].map((x) => Math.floor(ends.length * x)), ends.length - 22, ends.length - 5, ends.length - 2, ends.length - 1]
      for (const i of cuts) {
        for (const how of ['at', 'torn', 'changed', 'missing', 'other day']) {
          const from = i ? ends[i - 1] : KEEP_HEAD
          const d = memoryIO()
          const bytes = how === 'at' ? whole.slice(0, ends[i]) : how === 'torn' ? whole.slice(0, ends[i] - 7) : whole.slice()
          if (how === 'changed') bytes[ends[i] - 40] ^= 4
          if (how === 'missing') { bytes.copyWithin(from, ends[i]); bytes.fill(0, bytes.length - (ends[i] - from)) }
          if (how === 'other day') { putU32(bytes, from + 4 + 8, 20261117); putU32(bytes, ends[i] - 4, crc32(bytes, from + 4, ends[i] - 4)) }
          const h = await d.open(KEEP_FILE, { create: true }); h.write(bytes, 0); h.close()
          const r = await load(day, through, { disk: d })
          expect(r.state, `${how} frame ${i}`).toEqual(fresh.state)
          r.close()
          expect([...fileOf(d)], `${how} frame ${i}: and the file is whole again`).toEqual([...whole])
        }
      }
    })
  }

  it('K2b what follows the last proven frame goes: the file holds that day and nothing else', async () => {
    const { disk } = await keptThrough(REGULAR, 591)
    const want = fileOf((await keptThrough(REGULAR, 593)).disk).slice()
    const h = await disk.open(KEEP_FILE); h.write(new Uint8Array(50_000).fill(7), h.size()); h.close()
    const r = await load(REGULAR, 593, { disk })
    r.close()
    expect([...fileOf(disk)]).toEqual([...want])
  })

  it('K3 another day: never read, and emptied', async () => {
    const { disk } = await keptThrough(REGULAR, 599)
    expect(fileOf(disk).length).toBeGreaterThan(10_000)
    const fresh = await load(DAILY, 300)
    const r = await load(DAILY, 300, { disk })
    expect(bins(r)[0]).toBe('today.bin')
    expect(r.state).toEqual(fresh.state)
    r.close()
    const back = await load(REGULAR, 599, { disk })
    expect(bins(back)[0], 'the file is the new day only').toBe('today.bin')
  })

  it('K4 the day repaired since: not read; the same repair: read', async () => {
    const { disk } = await keptThrough(REGULAR, 591)
    const other = await load(REGULAR, 599, { disk, head: { repaired_at_ms: 5000, unproven: [] } })
    expect(bins(other)[0]).toBe('today.bin')
    expect(other.state).toEqual((await load(REGULAR, 599)).state)
    other.close()
    const same = await load(REGULAR, 600, { disk, head: { repaired_at_ms: 5000, unproven: [] } })
    expect(bins(same)).toEqual([`${hhmmOfSeq(600)}.bin`])
    same.close()
    // ...and a head that names a repair while the page is open: what is kept of the day goes
    const open = await load(REGULAR, 601, { disk, head: { repaired_at_ms: 5000, unproven: [] } })
    expect(open.keep.status().taking).toBe(true)
    open.keep.repairedAt(REGULAR.iso, 9000)
    expect(open.keep.status()).toMatchObject({ taking: false, drops: ['repaired'] })
    open.close()
    expect(fileOf(disk).length).toBe(0)
  })

  it('K5 a frame that does not link to the last one kept empties it', async () => {
    const { disk } = await keptThrough(REGULAR, 591)
    const frames = new Map(REGULAR.frames)
    frames.delete(595)                                        // published (596 links to it), and never had here
    const r = await load(REGULAR, 599, { disk, frames })
    expect(r.st.gaps.map((g) => g.reason), 'NON-VACUITY').toEqual(['not-received'])
    expect(r.keep.status()).toMatchObject({ taking: false, drops: ['unlinked'] })
    r.close()
    expect(fileOf(disk).length).toBe(0)
    // a hole the PUBLISHER has is linked past: kept
    const past = new Map(REGULAR.frames)
    past.delete(595)
    past.set(596, linked(REGULAR.frames.get(596), 594))
    const { disk: d2, r: first } = await keptThrough(REGULAR, 599, { frames: past })
    expect(first.keep.status().drops).toEqual([])
    const again = await load(REGULAR, 600, { disk: d2, frames: past })
    expect(bins(again)).toEqual([`${hhmmOfSeq(600)}.bin`])
    expect(again.st.gaps).toEqual([{ day: REGULAR.iso, fromSeq: 595, toSeq: 595, reason: 'not-published' }])
  })

  it('K6 a frame this decoder cannot read: the gap it always was, and the reading goes on', async () => {
    const frames = new Map(REGULAR.frames)
    frames.set(300, future(REGULAR.frames.get(300)))
    frames.set(598, future(REGULAR.frames.get(598)))          // ...and one read as its own minute file
    const fresh = await load(REGULAR, 601, { frames })
    expect(fresh.state.gaps.map((g) => g.reason)).toEqual(['refused', 'refused'])
    const { disk } = await keptThrough(REGULAR, 599, { frames })
    const r = await load(REGULAR, 601, { disk, frames })
    expect(bins(r)).toEqual([600, 601].map((s) => `${hhmmOfSeq(s)}.bin`))
    expect(r.state).toEqual(fresh.state)
  })

  it('K7 a bad write, a busy file, no room: nothing kept, and the load is as before', async () => {
    const fresh = (await load(REGULAR, 599)).state
    const bad = (how) => {
      const mem = memoryIO()
      let n = 0
      return { mem, io: { ...mem, async open(name, o) {
        const h = await mem.open(name, o)
        return { ...h, write: (u8, at) => { if (++n <= 50) return h.write(u8, at); if (how === 'throws') throw new Error('QuotaExceededError'); return h.write(u8.subarray(0, u8.length - 3), at) } }
      } } }
    }
    for (const how of ['throws', 'short']) {
      const { mem, io } = bad(how)
      const r = await load(REGULAR, 599, { disk: io })
      expect(r.state, how).toEqual(fresh)
      expect(r.keep.status(), how).toMatchObject({ taking: false, off: 'failed:write' })
      expect(mem.files.get(KEEP_FILE), how).toMatchObject({ size: 0, open: false })
    }
    const shared = memoryIO()
    const other = await shared.open(KEEP_FILE, { create: true })
    const waits = []
    const busy = await load(REGULAR, 599, { disk: shared, keepOpts: { wait: async (ms) => { waits.push(ms) } } })
    expect(busy.state).toEqual(fresh)
    expect(busy.keep.status().off).toBe('busy')
    expect(waits, 'looked at once more').toEqual([250])
    // ...and let go meanwhile (the page before this one): kept as ever
    const late = await load(REGULAR, 599, { disk: shared, keepOpts: { wait: async () => { other.close() } } })
    expect(late.keep.status()).toMatchObject({ off: null, taking: true, seq: 599 })
    late.close()
    const full = memoryIO()
    const none = await load(REGULAR, 599, { disk: full, keepOpts: { room: async () => false } })
    expect(none.state).toEqual(fresh)
    expect(none.keep.status().off).toBe('no-room')
    expect(full.files.get(KEEP_FILE)).toMatchObject({ size: 0, open: false })
    const { disk: old } = await keptThrough(DAILY, 300)
    await load(REGULAR, 599, { disk: old, keepOpts: { room: async () => false } })
    expect(old.files.get(KEEP_FILE), 'another day is not left there either').toMatchObject({ size: 0, open: false })
    // control: room is asked only where nothing is kept yet
    const { disk } = await keptThrough(REGULAR, 591)
    const has = await load(REGULAR, 599, { disk, keepOpts: { room: async () => { throw new Error('asked') } } })
    expect(has.st.catchUps.at(-1).kept.frames).toBe(592)
  })

  it('K7b given up for a pack: its bytes back, and nothing kept again', async () => {
    const { disk } = await keptThrough(REGULAR, 591)
    const size = fileOf(disk).length
    const idle = createDayKeep({ io: disk })
    expect(await idle.spare()).toBe(size)
    expect(disk.files.has(KEEP_FILE)).toBe(false)
    expect(await idle.spare(), 'none left').toBe(0)
    expect(await idle.open(REGULAR.iso)).toBe(null)
    expect(disk.files.has(KEEP_FILE)).toBe(false)
    // ...while it is taking frames, and while it is being read
    const r = await load(REGULAR, 591, { disk })
    const n = fileOf(disk).length
    expect(await r.keep.spare()).toBe(n)
    r.keep.add(REGULAR.iso, decodeFrame(REGULAR.frames.get(592)), REGULAR.frames.get(592))
    expect(r.keep.status()).toMatchObject({ taking: false, off: 'no-room' })
    expect(disk.files.has(KEEP_FILE)).toBe(false)
    const { disk: d2 } = await keptThrough(REGULAR, 591)
    const k = createDayKeep({ io: d2, yieldTo: () => Promise.resolve() })
    const [, freed] = await Promise.all([k.open(REGULAR.iso).then((b) => { k.cut(REGULAR.iso, 10, 3); return b }), k.spare()])
    expect(freed).toBeGreaterThan(0)
    expect(k.status().taking).toBe(false)
    expect(d2.files.has(KEEP_FILE)).toBe(false)
    // another worker holds it: nothing given back, and nothing thrown
    const held = memoryIO()
    const other = await held.open(KEEP_FILE, { create: true })
    expect(await createDayKeep({ io: held }).spare()).toBe(0)
    other.close()
  })

  it('K8 the read gives the thread back, and a replayed frame is never called its own minute file', async () => {
    const { disk } = await keptThrough(REGULAR, 591)
    let ms = 0
    let yields = 0
    const r = await load(REGULAR, 593, { disk, sliceMs: 5, elapsed: () => (ms += 1), yieldTo: () => { yields++; return Promise.resolve() } })
    expect(yields).toBeGreaterThan(50)
    expect(yields).toBeLessThan(200)
    expect(r.frames.filter((f) => f.file).map((f) => f.seq)).toEqual([592, 593])
    expect(r.frames.length).toBe(594)
  })

  it('K9 a hole it holds that the publisher repaired under the repair it names: told at once', async () => {
    const frames = new Map(REGULAR.frames)
    frames.delete(0)                                          // the publisher began a minute late
    frames.set(1, linked(REGULAR.frames.get(1), NO_SEQ))
    const head = { repaired_at_ms: 5000, unproven: [] }
    const { disk } = await keptThrough(REGULAR, 591, { frames, head: { repaired_at_ms: 5000, unproven: [[0, 0]] } })
    const still = await load(REGULAR, 592, { disk, frames, head: { repaired_at_ms: 5000, unproven: [[0, 0]] } })
    expect(still.repairs).toEqual([])
    still.close()
    const r = await load(REGULAR, 593, { disk, frames, head, rolled: 593 })
    expect(r.st.catchUps.at(-1).kept.frames, 'NON-VACUITY: from the file').toBeGreaterThan(500)
    expect(r.repairs.map((x) => x.gaps)).toEqual([[{ fromSeq: 0, toSeq: 0 }]])
  })

  it('the day turning while the page is open starts the new day on its own', async () => {
    const disk = memoryIO()
    const keep = createDayKeep({ io: disk })
    expect(await keep.open(REGULAR.iso)).toBe(null)
    const f = (b) => decodeFrame(b)
    keep.add(REGULAR.iso, f(REGULAR.frames.get(0)), REGULAR.frames.get(0))
    keep.add(DAILY.iso, f(DAILY.frames.get(DAILY.seqs[0])), DAILY.frames.get(DAILY.seqs[0]))
    expect(keep.status()).toMatchObject({ day: DAILY.iso, seq: DAILY.seqs[0], taking: true, drops: [] })
    keep.close()
    expect((await load(DAILY, 8, { disk })).st.catchUps.at(-1).kept.frames).toBe(1)
  })
})
