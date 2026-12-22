// @vitest-environment node
// THE DAY SNAPSHOT (lib/minuteFrames/consumer.js, snapshot.js, rollup.js `hold` / `preload`; 2026-12-21). A page opened
// mid-session read the whole day file (62 MB at 14:30 ET) before any device copy was current. The feed's consumer now
// reads the head's snapshot IN PART: the frames' chain and the shards of the symbols last read here in one request, the
// minute files since at the same time, the rest of the shards behind. These rails hold the REAL consumer + liveFeed +
// overlay to a device that replayed every frame one at a time:
//   P1 the publisher's fixture days (prices at every scale, av, daily rows with the prev close, a late bar, a
//      correction, an INCOMPLETE minute, a restart's hole and new epoch), cut at several places: the moment the catch-up
//      ends the symbols asked for read EXACTLY as the reference (every timeframe, D's server row), every other symbol
//      is refused 'loading' and nothing else; with every shard in, every read and the overlay's state are the reference's
//   P2 random days (holes, incomplete minutes, late and replaced bars, new epochs), random cuts, the shards landing in
//      random order between the minutes that keep coming: at every step a symbol that is in reads as the reference at
//      that step, one that is not is refused; at the end everything is the reference's
//   P3 no snapshot named, an edge without the route, bytes that do not prove themselves, a snapshot too far behind,
//      the switch off, frames kept from before: the day file, exactly as before
//   P4 a read of a symbol whose shard is not in asks for THAT shard, ahead of the stream; the first request carries at
//      most SNAP_FIRST_SHARDS shards (the names read last), the other names' shards come right behind it, unasked
//   P5 a snapshot that is gone, or whose shard never proves itself, after its chain was applied: the feed starts over,
//      and after SNAP_LOSSES_MAX its consumers read the day file
//   P6 a patch for a hole waits for the last shard, then proves its symbols as it does after the day file
//   P7 a day read from a snapshot is never kept across a reload, and the minute files are asked for together
//   P9 (review of #5765) F5 a whole-object stream that stalls without failing is given up after SNAP_STALL_MS and the
//      requests for shards bring the rest (the drain starts, the patches are taken); F6 a tick that fires while a
//      `syncNow` is in flight waits for it (one catch-up, no day file); F7 a device that holds part of the day and fell
//      far behind reads the day AGAIN from the snapshot, and lets go of what it holds only once the snapshot's answer
//      has proven itself; a snapshot read whole clears the feed's count of lost ones; a repair declared while shards
//      are still coming in starts the feed over on the repaired day
//   P8 the rollup's SINK hears what a frame-by-frame device's hears: every bar, its final flag, every PARTIAL mark (a
//      bucket that spans a gap the chain shows: before a frame's rows for a hole, after them for an incomplete minute)
//      and every stale mark (the overlay's reads cannot tell: it refuses a gap by its own rule)
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import { crc32, decodeFrame, hhmmOfSeq, FLAG_INCOMPLETE, NO_SEQ, KIND_LATE, KIND_REPLACE } from '../../lib/minuteFrames/codec'
import { createMinuteFrameConsumer, snapBatch, DEFAULT_BASE, SNAP_RETRY_MS, SNAP_FIRST_SHARDS, SNAP_BATCH_SHARDS, SNAP_PARTS_BYTES } from '../../lib/minuteFrames/consumer'
import { shardOf, snapMeta } from '../../lib/minuteFrames/snapshot'
import { writeSnapshot, snapResponse } from '../../lib/minuteFrames/testing/snapWriter'
import { writeFrame } from '../../lib/minuteFrames/testing/frameWriter'
import { createLiveOverlay, prevSessionISO } from './live'
import { createLiveFeed, SNAP_LOSSES_MAX } from './liveFeed'
import { STORED_TFS } from './tfs'

const fixture = (name) => new Uint8Array(fs.readFileSync(new URL(`../../../../tests/fixtures/minute_frames/${name}`, import.meta.url)))
const u32 = (b, p) => (b[p] | (b[p + 1] << 8) | (b[p + 2] << 16)) + b[p + 3] * 16777216
const putU32 = (b, p, v) => { b[p] = v & 255; b[p + 1] = (v >>> 8) & 255; b[p + 2] = (v >>> 16) & 255; b[p + 3] = Math.floor(v / 16777216) & 255 }
const settle = async (n = 30) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)) }
async function until(fn, what = 'condition', n = 4000) {
  for (let i = 0; i < n; i++) { if (fn()) return; await new Promise((r) => setTimeout(r, 0)) }
  throw new Error(`never: ${what}`)
}

function framesOf(today) {
  const out = []
  let pos = 16
  while (pos < today.length - 12) { const len = u32(today, pos); out.push(today.slice(pos + 4, pos + 4 + len)); pos += 4 + len }
  return out
}
/** A day file (UMT1) of `frames`. */
function todayOf(frames) {
  const last = decodeFrame(frames[frames.length - 1])
  const out = new Uint8Array(16 + frames.reduce((n, f) => n + 4 + f.length, 0) + 12)
  out.set([0x55, 0x4d, 0x54, 0x31, 1, 0, 0, 0])
  putU32(out, 8, last.day)
  putU32(out, 12, last.epoch)
  let pos = 16
  for (const f of frames) { putU32(out, pos, f.length); out.set(f, pos + 4); pos += 4 + f.length }
  putU32(out, pos, frames.length)
  putU32(out, pos + 4, last.seq)
  putU32(out, pos + 8, crc32(out, 0, pos + 8))
  return out
}
function rewrite(frame, { complete } = {}) {
  const f = frame.slice()
  if (complete) f[5] &= ~FLAG_INCOMPLETE
  putU32(f, f.length - 4, crc32(f, 0, f.length - 4))
  return f
}

/**
 * A day as the edge holds it: `frames` (raw, in order), the snapshot through frames[cut], the newest frame published
 * frames[head] (the ones after the snapshot are minute files), the day file through frames[cut].
 */
function dayOf(frames, { cut, head = cut, n = 256, snap = true } = {}) {
  const dec = frames.map((f) => decodeFrame(f))
  const d = String(dec[0].day)
  const day = `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`
  const S = writeSnapshot(frames.slice(0, cut + 1), { n })
  const D = {
    day, dayNum: dec[0].day, frames, dec, cut, head, n, snapBytes: S.bytes, meta: S.meta, sm: snapMeta({ snap: S.meta }),
    headJson: { day: dec[0].day, seq: dec[head].seq, today_seq: dec[cut].seq, ...(snap ? { snap: S.meta } : {}) },
    todayBytes: todayOf(frames.slice(0, cut + 1)),
    bySeq: new Map(dec.map((f, i) => [f.seq, i])),
    nowOf: (i) => (dec[i].minute + 1) * 60_000 + 8_000,
  }
  D.nowMs = D.nowOf(head)
  D.published = head
  return D
}

/** The edge: head.json, today.bin, the minute files through `D.published`, the snapshot (whole: a stream the test can
 *  hold; in parts). `on(file, url)` may answer first (a Response), or return a promise to wait on, or nothing. */
function edgeOf(D, { on = null, log = [], stream = 0 } = {}) {
  const fetchImpl = async (url, init) => {
    const file = String(url).slice(DEFAULT_BASE.length + 1).split('/')[1]
    log.push(file)
    if (on) { const r = await on(file, init); if (r instanceof Response) return r }
    if (file === 'head.json') return new Response(JSON.stringify(D.headJson))
    if (file === 'today.bin') return new Response(D.todayBytes.slice())
    if (file.startsWith('snap-')) return snapResponse(file, D.meta, D.snapBytes, { stream }) || new Response('{}', { status: 404 })
    const m = /^(\d{4})\.bin$/.exec(file)
    if (m) {
      for (let i = 0; i <= D.published; i++) if (hhmmOfSeq(D.dec[i].seq) === m[1]) return new Response(D.frames[i].slice())
    }
    return new Response('{}', { status: 404 })
  }
  return { fetchImpl, log }
}

/** The feed as the worker runs it, opened at D's present. `timers`: the consumer's waits before it asks for shards
 *  again; `stalls`: its deadlines (a request that has not answered); `ticks`: its own tick. None fires by itself. */
async function deviceOf(D, { fetchImpl = edgeOf(D).fetchImpl, snapshot = true, lazy = true, priority = [], keep = null, timers = [], stalls = [], ticks = [], sync = true, feedOpts = {} } = {}) {
  const overlay = createLiveOverlay({ nameOf: (s) => s })
  const setTimer = (fn) => { (fn.name === 'again' ? timers : fn.name === 'stalled' ? stalls : fn.name === 'tick' ? ticks : []).push(fn); return 0 }
  const feed = createLiveFeed({
    overlay, now: () => D.nowMs, keep, ...feedOpts,
    consumerOpts: { fetchImpl, now: () => D.nowMs, setTimer, clearTimer: () => {}, random: () => 0,
      // (the feed's own switch decides `snapshot` unless the test turns it off)
      lazyReplay: lazy, ...(snapshot ? {} : { snapshot: false }), priority: () => priority, sliceMs: 1e12, drainSliceMs: 1e12, yieldTo: () => Promise.resolve() },
  })
  feed.visible(true)
  const c = await feed.start()
  if (sync) await c.syncNow()
  return { overlay, feed, c, timers, stalls, ticks }
}

/** The reference: a device that replayed every frame through frames[upTo] one at a time (the day file, no snapshot). */
async function referenceOf(D, upTo = D.head) {
  const R = { ...D, headJson: { day: D.dayNum, seq: D.dec[upTo].seq, today_seq: D.dec[upTo].seq }, todayBytes: todayOf(D.frames.slice(0, upTo + 1)), nowMs: D.nowOf(upTo), published: upTo }
  const d = await deviceOf(R, { snapshot: false, lazy: false })
  return { ...d, R }
}

const symsOf = (D, upTo = D.frames.length - 1) => [...new Set(D.dec.slice(0, upTo + 1).flatMap((f) => [...f.symbols]))].sort()
function readOf(overlay, D, s, tf) {
  const asof = prevSessionISO(D.day)
  const r = overlay.read(s, tf, asof)
  return { why: overlay.why(s, tf, asof), r: r && { ...r, cols: r.cols && Object.fromEntries(Object.entries(r.cols).map(([k, v]) => [k, Array.from(v)])) } }
}
function reads(overlay, D, syms = symsOf(D)) {
  const out = {}
  for (const s of syms) for (const tf of STORED_TFS) out[`${s}|${tf}`] = readOf(overlay, D, s, tf)
  return out
}
const stateOf = (overlay) => { const s = overlay.state(); return { day: s.day, lastMinute: s.lastMinute, gapRth: s.gapRth, gapAny: s.gapAny, dailyOk: s.dailyOk, dailyRows: s.dailyRows } }
const gapsOf = (c) => c.status().gaps.map((g) => [g.fromSeq, g.toSeq, g.reason])
const isSnap = (f) => f.startsWith('snap-')
const isParts = (f) => isSnap(f) && f.includes('?parts=')
const isWhole = (f) => isSnap(f) && !f.includes('?')

/** A latch the edge's `on` waits at. */
function latch() {
  let open = false
  const waiting = []
  return { wait: () => (open ? null : new Promise((r) => waiting.push(r))), open() { open = true; for (const r of waiting.splice(0)) r() } }
}

const RICH = framesOf(fixture('day_rich.today.bin')).concat(framesOf(fixture('day_rich.tail.bin')))
/** The first frame after the restart's hole (the new epoch's first: every daily row again). */
const RICH_HOLE = RICH.findIndex((f, i) => i > 0 && decodeFrame(f).seq > decodeFrame(RICH[i - 1]).seq + 1)

describe('a day read from a snapshot is the day read frame by frame', () => {
  const days = [
    ['rich: head = the snapshot', () => RICH, { cut: RICH.length - 1 }],
    ['rich: the minutes since carry newer daily rows', () => RICH, { cut: RICH.length - 9, head: RICH.length - 1 }],
    ['rich: the restart (a hole, a new epoch, every daily row again) comes AFTER the snapshot', () => RICH, { cut: 40, head: 52 }],
    ['rich: the ONLY frame since is the new epoch\'s first, with every daily row again', () => RICH, { cut: RICH_HOLE - 1, head: RICH_HOLE }],
    ['rich: the incomplete minute comes after the snapshot', () => RICH, { cut: 15, head: 30 }],
    ['rich: before the open (no daily row yet)', () => RICH, { cut: 6, head: 9 }],
    ['regular: mid-session', () => framesOf(fixture('day_regular.today.bin')), { cut: 6 * 60 + 12, head: 6 * 60 + 25 }],
    ['halfday: after its close', () => framesOf(fixture('day_halfday.today.bin')), { cut: 9 * 60 + 30, head: 9 * 60 + 31 }],
    ['daily: after the close and the restart', () => framesOf(fixture('day_daily.today.bin')), { cut: 13 * 60 + 20, head: 13 * 60 + 32 }],
  ]
  for (const [name, frames, o] of days) {
    it(`P1 ${name}`, async () => {
      const D = dayOf(frames(), o)
      const ref = await referenceOf(D)
      const all = symsOf(D, D.head)
      const want = reads(ref.overlay, D, all)
      const first = all.filter((_s, i) => i % 3 === 0)
      const firstShards = new Set(first.map((s) => shardOf(s, D.n)))
      const inFirst = (s) => firstShards.has(shardOf(s, D.n))
      const gate = latch()
      const log = []
      const edge = edgeOf(D, { log, on: (f) => (isWhole(f) || (isParts(f) && log.filter(isParts).length > 1) ? gate.wait() : null) })
      const d = await deviceOf(D, { fetchImpl: edge.fetchImpl, priority: first })
      // ── the catch-up ended: ONE parts request (the chain + the shards asked for), no day file
      expect(log.filter((f) => f === 'today.bin')).toEqual([])
      expect(log.filter(isParts)).toHaveLength(1)
      const ranges = log.find(isParts).split('parts=')[1].split(',')
      expect(ranges[0]).toBe(`0:${D.meta.hdr + D.meta.chain}`)
      expect(ranges.length).toBe(1 + firstShards.size)
      expect(d.overlay.state().lastMinute, 'current to the newest frame published').toBe(D.dec[D.head].minute)
      expect(gapsOf(d.c)).toEqual(gapsOf(ref.c))
      expect(d.c.status().snap).toMatchObject({ used: 1, left: D.n - firstShards.size, lost: null })
      let refused = 0
      for (const s of all) {
        for (const tf of STORED_TFS) {
          const got = readOf(d.overlay, D, s, tf)
          if (inFirst(s)) expect(got, `${s} ${tf}: asked for, so it reads as the reference`).toEqual(want[`${s}|${tf}`])
          else { expect(got, `${s} ${tf}: its shard is not in`).toEqual({ why: 'loading', r: null }); refused++ }
        }
      }
      expect(refused, 'NON-VACUITY: some symbols were still out').toBeGreaterThan(0)
      expect(first.some((s) => want[`${s}|1`].r?.cols || want[`${s}|D`].r?.cols) || Object.values(want).every((x) => !x.r?.cols), 'NON-VACUITY: bars are read').toBe(true)
      // ── every shard in: everything is the reference's
      gate.open()
      await until(() => d.c.status().snap.left === 0, 'every shard in')
      expect(reads(d.overlay, D, all)).toEqual(want)
      expect(stateOf(d.overlay)).toEqual(stateOf(ref.overlay))
      expect(d.c.rollup.queued()).toBe(0)
      expect(d.c.status().catchUps.at(-1).snap).toMatchObject({ seq: D.dec[D.cut].seq, first: firstShards.size, frames: D.cut + 1 })
      expect(d.c.status().catchUps.at(-1).snap.allMs).not.toBeNull()
    })
  }

  it('P1 the rich day at the open exercises the refusals: a gap, the daily rows, the loading symbols', async () => {
    const D = dayOf(RICH, { cut: RICH.length - 9, head: RICH.length - 1 })
    const ref = await referenceOf(D)
    const want = reads(ref.overlay, D)
    const whys = new Set(Object.values(want).map((x) => x.why))
    expect(whys.has('gap') && whys.has('ok')).toBe(true)                        // the incomplete minute refuses intraday
    expect(want['ONLYDAY|D'].r.cols.c).toEqual([12.5])                          // a daily row with no minute behind it
    expect(want['AAA|D'].r).toMatchObject({ forming: 'D' })
    expect(stateOf(ref.overlay)).toMatchObject({ dailyOk: true, gapRth: true })
    expect(gapsOf(ref.c).map((g) => g[2])).toEqual(['before-first-frame', 'incomplete', 'not-published'])
  })
})

// ── random days ─────────────────────────────────────────────────────────────────────────────────────────────────

function rng(seed) {
  let x = seed >>> 0 || 1
  return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296 }
}
const M0 = Math.floor(Date.UTC(2026, 10, 18, 14, 25) / 60000)      // 09:25 ET
const RSYMS = [...Array.from({ length: 26 }, (_x, i) => `S${String(i).padStart(2, '0')}`), 'BRK-B', 'BF-A']

/** A random day of raw frames: holes (a seq never published), incomplete minutes, late and replaced bars, new epochs. */
function randomDay(seed, minutes = 75) {
  const r = rng(seed)
  const frames = []
  let prevSeq = NO_SEQ, epoch = 7
  const sent = new Map()
  const px = () => Math.round((10 + r() * 5) * 100) / 100
  const row = (sym) => { const o = px(), c = px(); return { sym, o, h: Math.max(o, c) + 0.05, l: Math.min(o, c) - 0.05, c, v: Math.floor(r() * 1000) } }
  for (let i = 0; i < minutes; i++) {
    const minute = M0 + i
    if (i > 2 && r() < 0.05) { if (r() < 0.5) epoch++; continue }         // a hole (sometimes a restart's: a new epoch after it)
    const rows = RSYMS.filter(() => r() < 0.7).map(row)
    for (const x of rows) { const m = sent.get(x.sym) || new Map(); sent.set(x.sym, m); m.set(minute, x) }
    const blocks = [{ rows }]
    if (i > 5 && r() < 0.25) {
      const sym = RSYMS[Math.floor(r() * RSYMS.length)]
      const lm = minute - 1 - Math.floor(r() * 30)
      const m = sent.get(sym) || new Map()
      sent.set(sym, m)
      if (lm >= M0 && !m.has(lm)) { const x = row(sym); m.set(lm, x); blocks.push({ minute: lm, kind: KIND_LATE, rows: [x] }) }
    }
    if (i > 5 && r() < 0.25) {
      const sym = RSYMS[Math.floor(r() * RSYMS.length)]
      const m = sent.get(sym)
      if (m && m.size) {
        const ks = [...m.keys()].filter((k) => k < minute)
        if (ks.length) { const rm = ks[Math.floor(r() * ks.length)]; const x = row(sym); m.set(rm, x); blocks.push({ minute: rm, kind: KIND_REPLACE, rows: [x] }) }
      }
    }
    frames.push(writeFrame({ minute, prevSeq, epoch, incomplete: r() < 0.04, blocks }))
    prevSeq = decodeFrame(frames[frames.length - 1]).seq
  }
  return frames
}

describe('whatever order the day arrives in', () => {
  for (let seed = 1; seed <= 12; seed++) {
    it(`P2 seed ${seed}`, async () => {
      const r = rng(seed * 7907)
      const frames = randomDay(seed)
      const cut = 20 + Math.floor(r() * 20)
      const head = Math.min(frames.length - 10, cut + Math.floor(r() * 12))
      const N = 8
      const D = dayOf(frames, { cut, head, n: N })
      const all = symsOf(D)
      const first = all.filter(() => r() < 0.15)
      // the stream of the whole snapshot, pushed by the test a few shards at a time; the parts asks answer at once
      let push = null
      const whole = new Response(new ReadableStream({ start(c) { push = (a, b) => (b >= D.snapBytes.length ? (c.enqueue(D.snapBytes.slice(a)), c.close()) : c.enqueue(D.snapBytes.slice(a, b))) } }))
      const edge = edgeOf(D, { on: (f) => (isWhole(f) ? whole : null) })
      const d = await deviceOf(D, { fetchImpl: edge.fetchImpl, priority: first })
      expect(d.c.status().snap.used).toBe(1)
      // (asked of the rollup, which refuses a held symbol without asking for its shard: the shards land when the test says)
      const loadedNow = (s) => { try { d.c.rollup.ensure(s); return true } catch (e) { if (e.loading) return false; throw e } }
      let at = D.head, sent = 0, compared = 0, refused = 0
      const check = async () => {
        const ref = await referenceOf(D, at)
        for (const s of all) {
          if (!loadedNow(s)) { refused++; continue }
          for (const tf of STORED_TFS) expect(readOf(d.overlay, D, s, tf), `${s} ${tf} at frame ${at}`).toEqual(readOf(ref.overlay, ref.R, s, tf))
          compared++
        }
      }
      await check()
      // the minutes keep coming while the shards land, a few at a time, in the object's order
      let k = 0
      while (k < N || at < frames.length - 1) {
        if (at < frames.length - 1 && (k >= N || r() < 0.6)) {
          at++
          D.published = at
          D.nowMs = D.nowOf(at)
          await d.c.askMinute(D.day, D.dec[at].seq)
        } else {
          k = Math.min(N, k + 1 + Math.floor(r() * 3))
          const to = k >= N ? D.snapBytes.length : D.sm.offs[k]
          push(sent, to)
          sent = to
          await until(() => d.c.status().snap.left <= N - k || d.c.status().snap.left === 0, `shards through ${k}`)
        }
        if (r() < 0.5) await check()
      }
      await until(() => d.c.status().snap.left === 0, 'every shard in')
      await settle()
      const ref = await referenceOf(D, at)
      expect(reads(d.overlay, D, all)).toEqual(reads(ref.overlay, ref.R, all))
      expect(stateOf(d.overlay)).toEqual(stateOf(ref.overlay))
      expect(gapsOf(d.c)).toEqual(gapsOf(ref.c))
      expect(compared, 'NON-VACUITY: symbols that were in were compared on the way').toBeGreaterThan(0)
      expect(refused + compared).toBeGreaterThan(all.length)
    })
  }
})

// ── the day file, as before ─────────────────────────────────────────────────────────────────────────────────────

describe('when the snapshot cannot be used the day file is read, as before', () => {
  const base = () => dayOf(RICH, { cut: RICH.length - 9, head: RICH.length - 1 })
  async function fallsBack(D, opts, { asks = 0 } = {}) {
    const log = []
    const edge = edgeOf(D, { log, on: opts.on || null })
    const d = await deviceOf(D, { fetchImpl: edge.fetchImpl, priority: ['AAA'], ...opts.device })
    const ref = await referenceOf(D)
    expect(log.filter((f) => f === 'today.bin'), 'the day file was read').toHaveLength(1)
    expect(log.filter(isSnap).length).toBe(asks)
    expect(reads(d.overlay, D)).toEqual(reads(ref.overlay, D))
    expect(stateOf(d.overlay)).toEqual(stateOf(ref.overlay))
    expect(d.c.status().snap.used).toBe(0)
    return { d, log }
  }

  it('P3 a head that names no snapshot (an older publisher; a day being rebuilt)', async () => {
    await fallsBack(dayOf(RICH, { cut: RICH.length - 9, head: RICH.length - 1, snap: false }), {})
    const D = base()
    D.headJson.snap = null
    await fallsBack(D, {})
  })

  it('P3 an edge without the route (404): the day file, and after two misses no snapshot is asked for again', async () => {
    const D = base()
    const { d } = await fallsBack(D, { on: (f) => (isSnap(f) ? new Response('{}', { status: 404 }) : null) }, { asks: 1 })
    expect(d.c.status().snap).toMatchObject({ off: false, misses: 1 })
    // a consumer whose catch-up fails twice with the snapshot missing (the day file down too) asks for no third
    const log = []
    let down = true
    const edge = edgeOf(D, { log, on: (f) => (isSnap(f) ? new Response('{}', { status: 404 }) : f === 'today.bin' && down ? new Response('', { status: 503 }) : null) })
    const e = await deviceOf(D, { fetchImpl: edge.fetchImpl, sync: false })
    await expect(e.c.syncNow()).rejects.toThrow(/503/)
    await expect(e.c.syncNow()).rejects.toThrow(/503/)
    expect(e.c.status().snap).toMatchObject({ off: true, misses: 2 })
    down = false
    await e.c.syncNow()
    expect(log.filter(isSnap)).toHaveLength(2)
    expect(reads(e.overlay, D)).toEqual(reads((await referenceOf(D)).overlay, D))
  })

  it('P3 bytes that do not prove themselves: a damaged chain, a header that is not the head\'s, another day\'s', async () => {
    const D = base()
    const flip = (at) => async (f) => {
      if (!isParts(f)) return null
      const u = new Uint8Array(await snapResponse(f, D.meta, D.snapBytes).arrayBuffer())
      u[at] ^= 0x20
      return new Response(u)
    }
    const a = await fallsBack(D, { on: flip(D.meta.hdr + 12) }, { asks: 1 })          // inside the chain's gzip
    expect(a.d.c.status().snap).toMatchObject({ off: true })
    expect(a.d.c.status().snap.refused).toBeTruthy()
    await fallsBack(D, { on: flip(30) }, { asks: 1 })                                   // a shard length in the header
    // the head's entry disagrees with the object (another snapshot under that name)
    const E = base()
    E.headJson.snap = { ...E.meta, shards: E.meta.shards.map((x, i) => (i === 0 ? x + 1 : i === 1 ? x - 1 : x)) }
    await fallsBack(E, {}, { asks: 1 })
    // short: the edge answered fewer bytes than asked
    await fallsBack(D, { on: async (f) => (isParts(f) ? new Response(new Uint8Array(40)) : null) }, { asks: 1 })
    // the snapshot of another day under today's head
    const other = dayOf(framesOf(fixture('day_regular.today.bin')), { cut: 400 })
    const F = base()
    F.headJson.snap = other.meta
    F.snapBytes = other.snapBytes
    F.meta = other.meta
    await fallsBack(F, {}, { asks: 1 })
  })

  it('P3 a snapshot too far behind the head, the switch off, and a consumer without the lazy replay', async () => {
    const far = dayOf(RICH, { cut: 30, head: 60 })
    far.headJson.today_seq = far.dec[58].seq
    far.todayBytes = todayOf(RICH.slice(0, 59))
    await fallsBack(far, {})
    await fallsBack(base(), { device: { snapshot: false } })
    await fallsBack(base(), { device: { lazy: false } })
  })

  it('P3 frames kept from before the reload, within reach of the head, are replayed; no snapshot is asked for', async () => {
    const D = base()
    const kept = RICH.slice(0, RICH.length - 6)
    const body = new Uint8Array(kept.reduce((n, f) => n + 4 + f.length, 0))
    let pos = 0
    for (const f of kept) { putU32(body, pos, f.length); body.set(f, pos + 4); pos += 4 + f.length }
    const added = []
    const keep = { open: async () => body, cut() {}, add: (_d, f) => added.push(f.seq), repairedAt() {}, drop() {}, close() {}, status: () => ({}) }
    const log = []
    const d = await deviceOf(D, { fetchImpl: edgeOf(D, { log }).fetchImpl, keep, priority: ['AAA'] })
    const ref = await referenceOf(D)
    expect(log.filter(isSnap)).toEqual([])
    expect(log.filter((f) => f === 'today.bin')).toEqual([])
    expect(reads(d.overlay, D)).toEqual(reads(ref.overlay, D))
    expect(added, 'the minute files since are kept').toEqual(D.dec.slice(RICH.length - 6).map((f) => f.seq))
  })
})

describe('the shards that are not in yet', () => {
  it('P4 a read of a symbol whose shard is not in asks for that shard, ahead of the stream', async () => {
    const D = dayOf(RICH, { cut: RICH.length - 9, head: RICH.length - 1 })
    const ref = await referenceOf(D)
    const gate = latch()
    const log = []
    const edge = edgeOf(D, { log, on: (f) => (isWhole(f) ? gate.wait() : null) })
    const d = await deviceOf(D, { fetchImpl: edge.fetchImpl, priority: ['AAA'] })
    const asof = prevSessionISO(D.day)
    expect(log.filter(isParts)).toHaveLength(1)
    expect(d.overlay.why('PENNY', '5', asof)).toBe('loading')
    expect(d.overlay.read('brk-b', 'D', asof)).toBeNull()             // (the reader's spelling: the same shard)
    await until(() => d.c.status().snap.shards === 3, 'their shards')
    const asked = log.filter(isParts)
    expect(asked).toHaveLength(2)
    const k1 = shardOf('PENNY', D.n), k2 = shardOf('BRK-B', D.n)
    expect(asked[1].split('parts=')[1].split(',').sort()).toEqual([`${D.sm.offs[k1]}:${D.sm.lens[k1]}`, `${D.sm.offs[k2]}:${D.sm.lens[k2]}`].sort())
    for (const s of ['PENNY', 'BRK-B']) for (const tf of STORED_TFS) expect(readOf(d.overlay, D, s, tf)).toEqual(readOf(ref.overlay, D, s, tf))
    expect(d.overlay.why('DDD', '5', asof)).toBe('loading')            // (a third shard: its own ask)
    expect(d.c.status().snap.demanded).toBe(2)
    gate.open()
    await until(() => d.c.status().snap.left === 0, 'every shard in')
    expect(reads(d.overlay, D)).toEqual(reads(ref.overlay, D))
  })

  it('P4 more names than the first request carries: the newest first, the others right behind, before any read', async () => {
    const D = dayOf(RICH, { cut: RICH.length - 9, head: RICH.length - 1 })
    const ref = await referenceOf(D)
    const names = symsOf(D)
    const shards = [...new Set(names.map((s) => shardOf(s, D.n)))]
    expect(shards.length, 'NON-VACUITY: more shards than the first request takes').toBeGreaterThan(SNAP_FIRST_SHARDS)
    const gate = latch()
    const log = []
    const edge = edgeOf(D, { log, on: (f) => (isWhole(f) ? gate.wait() : null) })
    const d = await deviceOf(D, { fetchImpl: edge.fetchImpl, priority: names })
    const asked = log.filter(isParts).map((f) => f.split('parts=')[1].split(','))
    expect(asked[0]).toHaveLength(1 + SNAP_FIRST_SHARDS)
    expect(asked[0].slice(1)).toEqual(shards.slice(0, SNAP_FIRST_SHARDS).map((k) => `${D.sm.offs[k]}:${D.sm.lens[k]}`))
    await until(() => d.c.status().snap.shards === shards.length, 'the other names\' shards')
    expect(log.filter(isParts)).toHaveLength(2)
    expect(log.filter(isParts)[1].split('parts=')[1].split(',')).toEqual(shards.slice(SNAP_FIRST_SHARDS).map((k) => `${D.sm.offs[k]}:${D.sm.lens[k]}`))
    expect(reads(d.overlay, D)).toEqual(reads(ref.overlay, D))        // every name read is in, the stream still held
    expect(d.c.status().snap.left).toBe(D.n - shards.length)
    gate.open()
    await until(() => d.c.status().snap.left === 0, 'every shard in')
  })

  it('P5 a snapshot gone after its chain was applied: the feed starts over, then reads the day file', async () => {
    const D = dayOf(RICH, { cut: RICH.length - 9, head: RICH.length - 1 })
    const ref = await referenceOf(D)
    const log = []
    let first = true
    const edge = edgeOf(D, { log, on: (f) => {
      if (!isSnap(f)) return null
      if (isParts(f) && first) { first = false; return null }          // the first ask answers; then the object is gone
      return new Response('{}', { status: 404 })
    } })
    const d = await deviceOf(D, { fetchImpl: edge.fetchImpl, priority: ['AAA'] })
    expect(d.c.status().snap.used).toBe(1)
    await until(() => d.feed.status().snapLosses === 1, 'the loss is told')
    const c2 = await d.feed.start()                                     // the feed's new consumer (its tick is the test's to run)
    expect(c2).not.toBe(d.c)
    await c2.syncNow()
    expect(d.feed.status().consumer).toMatchObject({ lastSeq: D.dec[D.head].seq, snap: { used: 0, misses: 1 } })
    expect(d.feed.status().resyncs.reasons).toEqual(['snapshot'])
    expect(log.filter((f) => f === 'today.bin')).toHaveLength(1)        // (its snapshot ask was a 404: the day file)
    expect(reads(d.overlay, D)).toEqual(reads(ref.overlay, D))
    expect(stateOf(d.overlay)).toEqual(stateOf(ref.overlay))
  })

  it('P5 a shard that never proves itself: asked again, then the snapshot is lost; after SNAP_LOSSES_MAX the day file', async () => {
    const D = dayOf(RICH, { cut: RICH.length - 9, head: RICH.length - 1 })
    const ref = await referenceOf(D)
    const bad = shardOf('PENNY', D.n)
    const broken = D.snapBytes.slice()
    broken[D.sm.offs[bad] + (D.sm.lens[bad] >> 1)] ^= 0x04
    const log = []
    const edge = edgeOf(D, { log, on: (f) => (isSnap(f) ? snapResponse(f, D.meta, broken) : null) })
    const timers = []
    const d = await deviceOf(D, { fetchImpl: edge.fetchImpl, priority: ['AAA'], timers })
    const asof = prevSessionISO(D.day)
    expect(bad).not.toBe(shardOf('AAA', D.n))
    for (let lost = 1; lost <= SNAP_LOSSES_MAX; lost++) {
      if (lost > 1) await (await d.feed.start()).syncNow()              // the feed's new consumer reads the snapshot again
      await until(() => d.feed.status().consumer?.snap.left === 1, 'every other shard in')
      expect(d.overlay.why('PENNY', '5', asof), 'its symbols stay refused').toBe('loading')
      expect(readOf(d.overlay, D, 'AAA', '5')).toEqual(readOf(ref.overlay, D, 'AAA', '5'))
      for (let t = 0; t < SNAP_RETRY_MS.length; t++) { await until(() => timers.length > 0, 'a retry wait'); timers.shift()() ; await settle(20) }
      await until(() => d.feed.status().snapLosses === lost, `loss ${lost}`)
    }
    const last = await d.feed.start()
    await last.syncNow()
    expect(d.feed.status().consumer).toMatchObject({ lastSeq: D.dec[D.head].seq, snap: { used: 0 } })
    expect(log.filter((f) => f === 'today.bin')).toHaveLength(1)
    expect(d.feed.status().resyncs.reasons).toEqual(Array(SNAP_LOSSES_MAX).fill('snapshot'))
    expect(reads(d.overlay, D)).toEqual(reads(ref.overlay, D))
  })

  it('P6 a patch waits for the last shard, then proves its symbols as after the day file', async () => {
    // the rich day without its incomplete minute: the restart's hole is its only regular-session gap
    const frames = RICH.map((f) => (decodeFrame(f).complete ? f : rewrite(f, { complete: true })))
    const D = dayOf(frames, { cut: frames.length - 9, head: frames.length - 1 })
    const hole = D.dec.findIndex((f, i) => i > 0 && f.seq > D.dec[i - 1].seq + 1)
    const m1 = D.dec[hole - 1].minute + 1, m2 = D.dec[hole].minute - 1
    expect(m2 - m1).toBeLessThan(3)
    const id = 1796830000000
    const patch = { v: 1, day: D.dayNum, id, k: 0, minutes: [[m1, m2]], symbols: ['AAA', 'PENNY'], rows: { [m1]: { AAA: [5, 5.5, 4.5, 5.25, 300] } } }
    D.headJson.patches = [{ id, n: 1, minutes: [[m1, m2]] }]
    const serve = (f) => (f === `patch-${id}-0.json` ? new Response(JSON.stringify(patch)) : null)
    const refEdge = edgeOf({ ...D, headJson: { ...D.headJson, snap: undefined, today_seq: D.dec[D.head].seq }, todayBytes: todayOf(frames.slice(0, D.head + 1)) }, { on: serve })
    const ref = await deviceOf(D, { fetchImpl: refEdge.fetchImpl, snapshot: false, lazy: false })
    const asof = prevSessionISO(D.day)
    expect(ref.overlay.why('AAA', '5', asof)).toBe('ok')
    expect(ref.overlay.why('CCC', '5', asof)).toBe('gap')
    const gate = latch()
    const log = []
    const edge = edgeOf(D, { log, on: (f) => serve(f) || (isWhole(f) ? gate.wait() : null) })
    const d = await deviceOf(D, { fetchImpl: edge.fetchImpl, priority: ['AAA'] })
    // AAA's shard is in, PENNY's is not: neither is proven yet (a proof is of the whole day; the patch waits)
    expect(log.filter((f) => f.startsWith('patch-'))).toEqual([])
    expect(d.overlay.why('AAA', '5', asof)).toBe('gap')
    expect(d.overlay.why('PENNY', '5', asof)).toBe('loading')
    gate.open()
    await until(() => d.c.status().snap.left === 0 && d.c.status().patches.applied === 1, 'the patch, after the last shard')
    expect(reads(d.overlay, D)).toEqual(reads(ref.overlay, D))
    expect(d.overlay.why('AAA', '5', asof)).toBe('ok')
    expect(d.overlay.why('PENNY', '5', asof)).toBe('ok')
  })

  it('P7 a day read from a snapshot is not kept across a reload; the minutes since are asked for together', async () => {
    const D = dayOf(RICH, { cut: RICH.length - 9, head: RICH.length - 1 })
    const added = []
    const keep = { open: async () => null, cut() {}, add: (_d, f) => added.push(f.seq), repairedAt() {}, drop() {}, close() {}, status: () => ({}) }
    const log = []
    const inFlight = { n: 0, max: 0 }
    const edge = edgeOf(D, { log, on: async (f) => { if (/^\d{4}\.bin$/.test(f) || isParts(f)) { inFlight.n++; inFlight.max = Math.max(inFlight.max, inFlight.n); await settle(3); inFlight.n-- } return null } })
    const d = await deviceOf(D, { fetchImpl: edge.fetchImpl, keep, priority: ['AAA'] })
    await until(() => d.c.status().snap.left === 0, 'every shard in')
    D.published = D.head
    expect(added).toEqual([])
    expect(log.filter((f) => /^\d{4}\.bin$/.test(f))).toHaveLength(8)
    expect(inFlight.max, 'the snapshot ask and the 8 minute files were in flight together').toBe(9)
    expect(snapMeta(D.headJson)).not.toBeNull()
  })
})

describe('the rollup\'s sink', () => {
  function sinkOf() {
    const bars = new Map(), partial = new Set(), staled = new Set(), gaps = []
    return {
      bars, partial, staled, gaps,
      upsert(sym, tf, bar, final) { const k = `${sym}|${tf}|${bar.t}`; bars.set(k, { ...bar, final: !!final }); if (bar.partial) partial.add(k) },
      stale(sym, tf, t) { staled.add(`${sym}|${tf}|${t}`) },
      gap(info) { gaps.push([info.fromMinute, info.toMinute, info.reason]) },
      reset() {}, frameDone() {}, daily() {},
    }
  }
  const view = (s) => ({ bars: Object.fromEntries([...s.bars].sort(([a], [b]) => (a < b ? -1 : 1))), partial: [...s.partial].sort(), stale: [...s.staled].sort(), gaps: s.gaps })
  async function consumerOf(D, opts) {
    const sink = sinkOf()
    const c = createMinuteFrameConsumer({ sink, fetchImpl: edgeOf(D).fetchImpl, now: () => D.nowMs, setTimer: () => 0, clearTimer: () => {}, random: () => 0, isVisible: () => true,
      sliceMs: 1e12, drainSliceMs: 1e12, yieldTo: () => Promise.resolve(), rollup: { tfs: ['1', '5', '15', '30', '60', '60e', 'D'] }, ...opts })
    await c.syncNow()
    return { c, sink }
  }

  for (const [name, frames, o] of [
    ['the rich day (a late first frame, an incomplete minute, a restart\'s hole)', () => RICH, { cut: RICH.length - 9, head: RICH.length - 1 }],
    ['the rich day, the hole and the incomplete minute after the snapshot', () => RICH, { cut: 15, head: 30 }],
    ['a random day', () => randomDay(5), { cut: 40, head: 52, n: 8 }],
    ['another random day', () => randomDay(9), { cut: 33, head: 33, n: 8 }],
  ]) {
    it(`P8 ${name}`, async () => {
      const D = dayOf(frames(), o)
      const R = { ...D, headJson: { day: D.dayNum, seq: D.dec[D.head].seq, today_seq: D.dec[D.head].seq }, todayBytes: todayOf(D.frames.slice(0, D.head + 1)) }
      const ref = await consumerOf(R, { snapshot: false, lazyReplay: false })
      const d = await consumerOf(D, { snapshot: true, lazyReplay: true, priority: () => symsOf(D).slice(0, 3) })
      expect(d.c.status().snap.used).toBe(1)
      await until(() => d.c.status().snap.left === 0 && d.c.rollup.queued() === 0, 'every shard in and applied')
      expect(view(d.sink)).toEqual(view(ref.sink))
      expect(ref.sink.partial.size, 'NON-VACUITY: buckets span a gap').toBeGreaterThan(0)
      expect(ref.sink.gaps.length).toBeGreaterThan(0)
    })
  }
})

// ── review of #5765 ─────────────────────────────────────────────────────────────────────────────────────────────

describe('nothing of the snapshot waits for ever, and one catch-up runs at a time', () => {
  const base = () => dayOf(RICH, { cut: RICH.length - 9, head: RICH.length - 1 })

  for (const how of ['the answer never comes', 'its body stops after the first bytes']) {
    it(`P9 F5 a stream that stalls (${how}) is given up; the requests for shards bring the rest`, async () => {
      const D = base()
      const ref = await referenceOf(D)
      const log = []
      let cancelled = 0
      const never = new Promise(() => {})
      const edge = edgeOf(D, { log, on: (f, init) => {
        if (!isWhole(f)) return null
        if (how === 'the answer never comes') { init?.signal?.addEventListener('abort', () => { cancelled++ }); return never }
        let sent = false
        return new Response(new ReadableStream({ pull(c) { if (sent) return never; sent = true; c.enqueue(D.snapBytes.slice(0, D.sm.offs[3])) }, cancel() { cancelled++ } }))
      } })
      const d = await deviceOf(D, { fetchImpl: edge.fetchImpl, priority: ['AAA'] })
      await settle(40)
      const left = d.c.status().snap.left
      expect(left).toBeGreaterThan(200)                                  // the stream brought (at most) its first shards
      expect(log.filter(isParts)).toHaveLength(1)
      expect(d.c.rollup.queued(), 'nothing drains while shards are out').toBeGreaterThan(0)
      // no byte for SNAP_STALL_MS: the deadline in force fires
      expect(d.stalls.length).toBeGreaterThan(0)
      d.stalls.at(-1)()
      await until(() => d.c.status().snap.left === 0, 'every shard in, by the requests for parts')
      expect(d.c.status().snap).toMatchObject({ stalls: 1, lost: null, retries: 0 })
      expect(cancelled, 'the stalled request is let go').toBe(1)
      expect(log.filter(isParts).length).toBeGreaterThan(1)
      for (const f of log.filter(isParts).slice(1)) expect(f.split('parts=')[1].split(',').length).toBeLessThanOrEqual(SNAP_BATCH_SHARDS)
      await until(() => d.c.rollup.queued() === 0, 'the drain ran')
      expect(reads(d.overlay, D)).toEqual(reads(ref.overlay, D))
      expect(stateOf(d.overlay)).toEqual(stateOf(ref.overlay))
      // a deadline nobody cleared says nothing once its request has answered
      for (const fn of d.stalls) fn()
      await settle(10)
      expect(d.c.status().snap).toMatchObject({ stalls: 1, lost: null })
      expect(reads(d.overlay, D)).toEqual(reads(ref.overlay, D))
    })
  }

  it('P9 F5 a request for parts carries at most SNAP_BATCH_SHARDS shards and SNAP_PARTS_BYTES bytes (always one)', () => {
    const lens = [100, 200, 300, 400, 5_000_000, 10]
    expect(snapBatch(lens, [0, 1, 2, 3, 5], 3)).toEqual([0, 1, 2])
    expect(snapBatch(lens, [0, 1, 2, 3], 9, 650)).toEqual([0, 1, 2])
    expect(snapBatch(lens, [3, 4, 5])).toEqual([3])                       // (the next would pass the bytes)
    expect(snapBatch(lens, [4, 5])).toEqual([4])                          // (one shard, whatever its size)
    expect(snapBatch(lens, [])).toEqual([])
    expect(SNAP_PARTS_BYTES).toBeLessThan(4 * 1024 * 1024)                // (the edge refuses an ask over 4 MB)
  })

  it('P9 F6 a tick that fires while syncNow is in flight waits for it: one catch-up, no day file', async () => {
    const D = base()
    const gate = latch()
    const log = []
    const edge = edgeOf(D, { log, on: (f) => (f === 'head.json' ? gate.wait() : null) })
    const d = await deviceOf(D, { fetchImpl: edge.fetchImpl, priority: ['AAA'], sync: false })
    expect(d.ticks).toHaveLength(1)                                      // (start scheduled the consumer's first tick)
    const first = d.c.syncNow()                                          // a page became visible: catch up now
    await settle(5)
    const tick = d.ticks[0]()                                            // ...and the tick fires while it is in flight
    await settle(5)
    expect(log.filter((f) => f === 'head.json'), 'the tick asked for nothing yet').toHaveLength(1)
    gate.open()
    await first
    await tick
    await until(() => d.c.status().snap.left === 0, 'every shard in')
    expect(log.filter((f) => f === 'today.bin')).toEqual([])
    expect(log.filter((f) => f === 'head.json')).toHaveLength(1)        // (the tick found the device current)
    expect(d.c.status().snap.used).toBe(1)
    expect(d.c.status().lastSeq).toBe(D.dec[D.head].seq)
    // the other order (a tick's catch-up in flight, then syncNow) was already one after the other: still so
    const E = base()
    const g2 = latch()
    const log2 = []
    const e = await deviceOf(E, { fetchImpl: edgeOf(E, { log: log2, on: (f) => (f === 'head.json' ? g2.wait() : null) }).fetchImpl, sync: false })
    const t2 = e.ticks[0]()
    await settle(5)
    const s2 = e.c.syncNow()
    await settle(5)
    g2.open()
    await Promise.all([t2, s2])
    expect(log2.filter((f) => f === 'today.bin')).toEqual([])
    expect(e.c.status().snap.used).toBe(1)
  })
})

describe('a device that holds part of the day and fell far behind', () => {
  // the rich day without its incomplete minute (the restart's hole is its only regular-session gap), and a patch for it
  const FR = RICH.map((f) => (decodeFrame(f).complete ? f : rewrite(f, { complete: true })))
  const HOLE = RICH_HOLE
  const patchOf = (D) => {
    const m1 = D.dec[HOLE - 1].minute + 1, m2 = D.dec[HOLE].minute - 1
    const id = 1796830000000
    return { head: [{ id, n: 1, minutes: [[m1, m2]] }], file: `patch-${id}-0.json`,
      body: { v: 1, day: D.dayNum, id, k: 0, minutes: [[m1, m2]], symbols: ['AAA'], rows: { [m1]: { AAA: [5, 5.5, 4.5, 5.25, 300] } } } }
  }
  /** An edge whose day the test swaps (`at.D`). */
  function movingEdge(at, { on = null, log = [] } = {}) {
    return { log, fetchImpl: async (url, init) => {
      const file = String(url).slice(DEFAULT_BASE.length + 1).split('/')[1]
      if (file.startsWith('patch-') && at.patch && file === at.patch.file) { log.push(file); return new Response(JSON.stringify(at.patch.body)) }
      return edgeOf(at.D, { on, log }).fetchImpl(url, init)
    } }
  }

  for (const firstBy of ['a snapshot', 'the day file']) {
    it(`P9 F7 after ${firstBy}: the day AGAIN from the newer snapshot, never the day file`, async () => {
      const D1 = dayOf(FR, { cut: 28, head: 30, snap: firstBy === 'a snapshot' })
      const D2 = dayOf(FR, { cut: FR.length - 3, head: FR.length - 1 })
      D2.meta.name = D2.meta.name.replace('1795000000000', '1795000000777')          // (another object than D1's)
      D2.headJson.snap = D2.meta
      const at = { D: D1, patch: null }
      const edge = movingEdge(at)
      // (the device's clock is the day's in force)
      const clock = { get nowMs() { return at.D.nowMs } }
      const overlay = createLiveOverlay({ nameOf: (s) => s })
      const feed = createLiveFeed({ overlay, now: () => clock.nowMs, consumerOpts: { fetchImpl: edge.fetchImpl, now: () => clock.nowMs, setTimer: () => 0, clearTimer: () => {}, random: () => 0, priority: () => ['AAA', 'PENNY'], sliceMs: 1e12, drainSliceMs: 1e12, yieldTo: () => Promise.resolve() } })
      feed.visible(true)
      const c = await feed.start()
      await c.syncNow()
      await until(() => c.status().snap.seq == null || c.status().snap.left === 0, 'the first load')
      expect(c.status().lastSeq).toBe(D1.dec[30].seq)
      expect(c.status().snap.used).toBe(firstBy === 'a snapshot' ? 1 : 0)
      const resets = overlay.state().resets
      // ── asleep: the head is now more than twenty frames on, and names a snapshot; a hole came in between, patched
      at.patch = patchOf(D2)
      D2.headJson.patches = at.patch.head
      at.D = D2
      edge.log.length = 0
      await c.syncNow()
      expect(edge.log.filter((f) => f === 'today.bin'), 'not the day file').toEqual([])
      expect(edge.log.filter(isParts)).toHaveLength(1)
      expect(edge.log.find(isParts)).toContain(D2.meta.name)
      expect(c.status().snap).toMatchObject({ again: 1, seq: D2.dec[D2.cut].seq })
      expect(overlay.state().resets, 'what it held was let go').toBe(resets + 1)
      expect(c.status().lastSeq).toBe(D2.dec[D2.head].seq)
      await until(() => c.status().snap.left === 0 && c.status().patches.applied === 1, 'every shard in, then the patch its head named')
      const refEdge = movingEdge({ D: { ...D2, headJson: { ...D2.headJson, snap: undefined, today_seq: D2.dec[D2.head].seq }, todayBytes: todayOf(FR.slice(0, D2.head + 1)) }, patch: at.patch })
      const ref = await deviceOf(D2, { fetchImpl: refEdge.fetchImpl, snapshot: false, lazy: false })
      expect(reads(overlay, D2)).toEqual(reads(ref.overlay, D2))
      expect(stateOf(overlay)).toEqual(stateOf(ref.overlay))
      expect(overlay.why('AAA', '5', prevSessionISO(D2.day)), 'NON-VACUITY: the patch lifted the hole for AAA').toBe('ok')
    })
  }

  it('P9 F7 what it holds is let go only once the snapshot has proven itself: a snapshot that is not there costs nothing', async () => {
    const D1 = dayOf(FR, { cut: 28, head: 30 })
    const D2 = dayOf(FR, { cut: FR.length - 3, head: FR.length - 1 })
    D2.meta.name = D2.meta.name.replace('1795000000000', '1795000000777')
    D2.headJson.snap = D2.meta
    const at = { D: D1 }
    const log = []
    const edge = { fetchImpl: (url, init) => edgeOf(at.D, { log, on: (f) => (at.D === D2 && isSnap(f) ? new Response('{}', { status: 404 }) : null) }).fetchImpl(url, init) }
    const clock = { get nowMs() { return at.D.nowMs } }
    const overlay = createLiveOverlay({ nameOf: (s) => s })
    const feed = createLiveFeed({ overlay, now: () => clock.nowMs, consumerOpts: { fetchImpl: edge.fetchImpl, now: () => clock.nowMs, setTimer: () => 0, clearTimer: () => {}, random: () => 0, priority: () => ['AAA'], sliceMs: 1e12, drainSliceMs: 1e12, yieldTo: () => Promise.resolve() } })
    feed.visible(true)
    const c = await feed.start()
    await c.syncNow()
    await until(() => c.status().snap.left === 0, 'the first load')
    const resets = overlay.state().resets
    at.D = D2
    log.length = 0
    await c.syncNow()
    expect(log.filter(isSnap)).toHaveLength(1)                           // asked, not there
    expect(log.filter((f) => f === 'today.bin')).toHaveLength(1)         // the rest of the day from the day file, as before
    expect(overlay.state().resets, 'nothing was let go').toBe(resets)
    expect(c.status().snap.again).toBe(0)
    const ref = await referenceOf(D2)
    expect(reads(overlay, D2)).toEqual(reads(ref.overlay, D2))
    expect(stateOf(overlay)).toEqual(stateOf(ref.overlay))
  })

  it('P9 a snapshot read whole clears the count of lost ones: two losses apart never turn snapshots off', async () => {
    const D = dayOf(RICH, { cut: RICH.length - 9, head: RICH.length - 1 })
    const state = { gone: true }
    let first = true
    const edge = edgeOf(D, { on: (f) => {
      if (!isSnap(f) || !state.gone) return null
      if (isParts(f) && first) { first = false; return null }
      return new Response('{}', { status: 404 })
    } })
    const d = await deviceOf(D, { fetchImpl: edge.fetchImpl, priority: ['AAA'] })
    await until(() => d.feed.status().snapLosses === 1, 'a first loss')
    state.gone = false
    const c2 = await d.feed.start()
    await c2.syncNow()
    expect(c2.status().snap.used).toBe(1)
    await until(() => c2.status().snap.left === 0, 'read whole')
    expect(d.feed.status().snapLosses).toBe(0)
  })

  it('P9 a repair declared while shards are still coming in: the feed starts over on the repaired day', async () => {
    // the day from 04:00 (no late first frame), one hole of two minutes at 09:40 that the publisher then repairs
    const M4 = Math.floor(Date.UTC(2026, 10, 18, 9, 0) / 60000)             // 04:00 ET
    const N = 350, H0 = 340
    const mk = (i, prevSeq, v) => writeFrame({ minute: M4 + i, prevSeq, epoch: 7, blocks: [{ rows: RSYMS.filter((_s, j) => (i + j) % 3 !== 0).map((sym, j) => ({ sym, o: 10 + j, h: 10.5 + j + v, l: 9.5 + j, c: 10.25 + j, v: 100 + i })) }] })
    const holed = [], whole = []
    for (let i = 0; i < N; i++) {
      const inHole = i === H0 || i === H0 + 1
      if (!inHole) holed.push(mk(i, i === 0 ? NO_SEQ : i === H0 + 2 ? H0 - 1 : i - 1, 0))
      whole.push(mk(i, i === 0 ? NO_SEQ : i - 1, 0))
    }
    const D1 = dayOf(holed, { cut: holed.length - 4, head: holed.length - 1, n: 8 })
    const D2 = dayOf(whole, { cut: whole.length - 2, head: whole.length - 1, n: 8 })
    D2.meta.name = D2.meta.name.replace('1795000000000', '1795000000999')
    D2.headJson = { ...D2.headJson, snap: D2.meta, repaired_at_ms: 1795000000500, unproven: [] }
    const at = { D: D1 }
    const gate = latch()
    const log = []
    const edge = { fetchImpl: (url, init) => edgeOf(at.D, { log, on: (f) => (at.D === D1 && (isWhole(f) || (isParts(f) && log.filter(isParts).length > 1)) ? gate.wait() : null) }).fetchImpl(url, init) }
    const clock = { ms: D1.nowMs }
    const overlay = createLiveOverlay({ nameOf: (s) => s })
    const feed = createLiveFeed({ overlay, now: () => clock.ms, consumerOpts: { fetchImpl: edge.fetchImpl, now: () => clock.ms, setTimer: () => 0, clearTimer: () => {}, random: () => 0, priority: () => ['S00'], sliceMs: 1e12, drainSliceMs: 1e12, yieldTo: () => Promise.resolve() } })
    feed.visible(true)
    const c1 = await feed.start()
    await c1.syncNow()
    const asof = prevSessionISO(D1.day)
    expect(c1.status().gaps.map((g) => g.reason)).toEqual(['not-published'])
    expect(c1.status().snap.left, 'shards are still out').toBeGreaterThan(0)
    expect(overlay.why('S00', '5', asof)).toBe('gap')                        // its shard is in: the hole refuses it
    // ── the publisher declares the repair: the head says so, and names the snapshot of the repaired day
    at.D = D2
    clock.ms = D2.nowMs + 20_000
    await c1._step()
    await settle(5)
    expect(feed.status().resyncs.reasons).toEqual(['repair'])
    const c2 = await feed.start()
    expect(c2).not.toBe(c1)
    await c2.syncNow()
    await until(() => c2.status().snap.left === 0, 'the repaired day, every shard')
    const ref = await referenceOf(D2)
    expect(c2.status().gaps).toEqual([])
    expect(reads(overlay, D2)).toEqual(reads(ref.overlay, D2))
    expect(stateOf(overlay)).toEqual(stateOf(ref.overlay))
    expect(overlay.why('S00', '5', asof)).toBe('ok')
    // the replaced consumer's shards, when they finally come, reach nobody
    gate.open()
    await settle(40)
    expect(reads(overlay, D2)).toEqual(reads(ref.overlay, D2))
    expect(stateOf(overlay)).toEqual(stateOf(ref.overlay))
  })
})

