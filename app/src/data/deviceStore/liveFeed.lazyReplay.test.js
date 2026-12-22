// @vitest-environment node
// THE REPLAY IS LAZY (lib/minuteFrames/consumer.js, rollup.js; 2026-12-21). A page opened mid-session read the whole
// day file and replayed it frame by frame through the rollup into the overlay (~650 frames, ~19 s in the browser at
// 14:30 ET), and until it neared the present every device copy was refused stale. The feed's consumer now QUEUES each
// symbol's rows, so the overlay is current to the newest frame as soon as the frames are read, and a symbol's rows are
// applied when it is first read (live.js `ensure`) or drained in the background.
//   Y1 the moment the frames are read (nothing drained yet), every read equals a device that applied them one frame at
//      a time: each timeframe of each symbol, D's server row and its `noDayRow` included; then drained, the same
//   Y2 a hole the publisher left and an INCOMPLETE minute: the same refusals and the same bars as one frame at a time
//   Y3 a symbol whose queued rows cannot be applied is never read ('replay'); nothing queued: no ensure at all
//   Y4 the feed points the overlay at ITS consumer's rollup: a re-sync's new one, and none once stopped
//   Y5 the drain runs in slices behind the replay's own yield, and a new day ends it
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import { crc32, decodeFrame, hhmmOfSeq, todayInfo, FLAG_INCOMPLETE } from '../../lib/minuteFrames/codec'
import { createMinuteFrameConsumer, DEFAULT_BASE } from '../../lib/minuteFrames/consumer'
import { createLiveOverlay, prevSessionISO } from './live'
import { createLiveFeed } from './liveFeed'
import { STORED_TFS } from './tfs'

const fixture = (name) => new Uint8Array(fs.readFileSync(new URL(`../../../../tests/fixtures/minute_frames/${name}`, import.meta.url)))
const u32 = (b, p) => (b[p] | (b[p + 1] << 8) | (b[p + 2] << 16)) + b[p + 3] * 16777216
const putU32 = (b, p, v) => { b[p] = v & 255; b[p + 1] = (v >>> 8) & 255; b[p + 2] = (v >>> 16) & 255; b[p + 3] = (v >>> 24) & 255 }

function framesOf(raw) {
  const out = []
  let pos = 16
  while (pos < raw.length - 12) { const len = u32(raw, pos); out.push(raw.slice(pos + 4, pos + 4 + len)); pos += 4 + len }
  return out
}
function todayOf(raw, frames) {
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
function rewrite(frame, { prevSeq, incomplete } = {}) {
  const f = frame.slice()
  if (prevSeq != null) putU32(f, 16, prevSeq)
  if (incomplete) f[5] |= FLAG_INCOMPLETE
  putU32(f, f.length - 4, crc32(f, 0, f.length - 4))
  return f
}

/** The day file holding frames 0..upTo of `name` (with `edit` applied: seq -> bytes | null to leave it out). */
function dayOf(name, upTo, edit = {}) {
  const raw = fixture(name)
  const all = framesOf(raw)
  const frames = []
  for (let s = 0; s <= upTo && s < all.length; s++) {
    const f = s in edit ? edit[s] : all[s]
    if (f) frames.push(f)
  }
  const info = todayInfo(raw)
  const d = String(info.day)
  const day = `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`
  const last = decodeFrame(frames[frames.length - 1])
  return { day, dayNum: info.day, frames, last, bytes: todayOf(raw, frames), nowMs: (last.minute + 1) * 60_000 + 8_000, all }
}

function edgeOf(D) {
  return async (url) => {
    const file = url.slice(DEFAULT_BASE.length + 1).split('/')[1]
    if (file === 'head.json') return new Response(JSON.stringify({ day: D.dayNum, seq: D.last.seq, today_seq: D.last.seq }))
    if (file === 'today.bin') return new Response(D.bytes)
    return new Response('{}', { status: 404 })
  }
}

/** A gate the drain waits at (the consumer's yieldTo): closed, nothing past the first slice is drained. */
function gate() {
  let open = false
  const waiting = []
  return {
    yieldTo: () => (open ? Promise.resolve() : new Promise((r) => waiting.push(r))),
    open() { open = true; for (const r of waiting.splice(0)) r() },
  }
}

/** The feed as the worker runs it (live.js overlay, the real consumer), opened at D's present. */
async function deviceOf(D, { lazy = true, g = gate() } = {}) {
  const overlay = createLiveOverlay({ nameOf: (s) => s })
  const feed = createLiveFeed({
    overlay, now: () => D.nowMs,
    consumerOpts: { fetchImpl: edgeOf(D), now: () => D.nowMs, setTimer: () => 0, clearTimer: () => {}, random: () => 0, lazyReplay: lazy, sliceMs: 1e12, drainSliceMs: 0, yieldTo: g.yieldTo },
  })
  feed.visible(true)
  const c = await feed.start()
  await c.syncNow()
  return { overlay, feed, c, g }
}

const symsOf = (D) => [...new Set(D.frames.flatMap((b) => decodeFrame(b).symbols))].sort()
function reads(overlay, D) {
  const asof = prevSessionISO(D.day)
  const out = {}
  for (const s of symsOf(D)) {
    for (const tf of STORED_TFS) {
      const r = overlay.read(s, tf, asof)
      out[`${s}|${tf}`] = { why: overlay.why(s, tf, asof), r: r && { ...r, cols: r.cols && Object.fromEntries(Object.entries(r.cols).map(([k, v]) => [k, Array.from(v)])) } }
    }
  }
  return out
}

describe('the lazy replay reads exactly as one frame at a time', () => {
  for (const [name, upTo] of [['day_regular.today.bin', 6 * 60 + 25], ['day_daily.today.bin', 10 ** 6]]) {
    it(`Y1 ${name}: at once (nothing drained), and drained`, async () => {
      const D = dayOf(name, upTo)
      const ref = await deviceOf(D, { lazy: false })
      const want = reads(ref.overlay, D)
      const d = await deviceOf(D)
      expect(d.overlay.state().lastMinute, 'current to the newest frame at once').toBe(D.last.minute)
      const queued = d.c.rollup.queued()
      expect(queued, 'NON-VACUITY: one slice drained (one symbol), the rest queued').toBeGreaterThan(1)
      expect(reads(d.overlay, D)).toEqual(want)
      expect(d.c.rollup.queued(), 'each read applied its symbol').toBe(0)
      // drained in the background instead (no read first): the same
      const e = await deviceOf(D)
      expect(e.c.rollup.queued()).toBeGreaterThan(0)
      e.g.open()
      for (let i = 0; i < 200 && e.c.rollup.queued(); i++) await new Promise((r) => setTimeout(r, 0))
      expect(e.c.rollup.queued()).toBe(0)
      expect(e.c.status().catchUps.at(-1).apply.drain).toMatchObject({ symbols: queued + 1 })
      expect(reads(e.overlay, D)).toEqual(want)
      expect(Object.values(want).some((x) => x.r?.cols), 'NON-VACUITY: bars are read').toBe(true)
    })
  }

  it('Y2 a hole the publisher left and an INCOMPLETE minute: the same refusals and bars', async () => {
    const base = dayOf('day_regular.today.bin', 7 * 60)
    const D = dayOf('day_regular.today.bin', 7 * 60, {
      [5 * 60 + 2]: null, [5 * 60 + 3]: rewrite(base.all[5 * 60 + 3], { prevSeq: 5 * 60 + 1 }),   // 09:02 never published
      [6 * 60 + 10]: rewrite(base.all[6 * 60 + 10], { incomplete: true }),                           // 10:10 socket down
    })
    const want = reads((await deviceOf(D, { lazy: false })).overlay, D)
    const d = await deviceOf(D)
    expect(d.c.status().gaps.map((g) => g.reason)).toEqual(['not-published', 'incomplete'])
    expect(reads(d.overlay, D)).toEqual(want)
    expect(Object.values(want).some((x) => x.why === 'gap'), 'NON-VACUITY: the hole refuses').toBe(true)
  })
})

describe('the overlay asks before it reads', () => {
  it('Y3 a symbol whose rows cannot be applied is never read; nothing set: nothing asked', () => {
    const o = createLiveOverlay()
    o.sink.reset({ day: '2026-11-18' })
    o.sink.upsert('AAA', '1', { t: Date.UTC(2026, 10, 18, 15, 0) / 1000, o: 1, h: 1, l: 1, c: 1, v: 1 }, true)
    o.sink.frameDone({ day: '2026-11-18', minute: Date.UTC(2026, 10, 18, 15, 0) / 60000 })
    expect(o.why('AAA', '1', '2026-11-17')).toBe('ok')
    const asked = []
    o.setEnsure((s) => { asked.push(s); if (s === 'AAA') throw new Error('half applied') })
    expect(o.read('AAA', '1', '2026-11-17')).toBeNull()
    expect(o.why('AAA', '1', '2026-11-17')).toBe('replay')
    expect(o.why('BBB', '1', '2026-11-17')).toBe('ok')
    expect(asked).toEqual(['AAA', 'AAA', 'BBB'])
    o.setEnsure(null)
    expect(o.why('AAA', '1', '2026-11-17')).toBe('ok')
  })

  it('Y4 the feed points the overlay at its own consumer: a re-sync\'s new one, and none once stopped', async () => {
    const set = []
    const overlay = { sink: { reset() {}, upsert() {}, stale() {}, gap() {}, frameDone() {} }, clear() {}, state: () => ({}), setEnsure: (fn) => set.push(fn) }
    const made = []
    const load = () => ({ createMinuteFrameConsumer: (opts) => { const c = { opts, start() {}, stop() {}, syncNow: async () => ({}), status: () => ({}), rollup: { ensure: (n) => c.asked.push(n) }, asked: [] }; made.push(c); return c } })
    const feed = createLiveFeed({ overlay, load })
    await feed.start()
    expect(made[0].opts.lazyReplay).toBe(true)
    set.at(-1)('AAA')
    expect(made[0].asked).toEqual(['AAA'])
    expect(feed.resync('manual', { force: true })).toBe(true)
    set.at(-1)('BBB')
    expect(made[1].asked).toEqual(['BBB'])
    set.at(-2)('CCC')                                   // the replaced consumer's: asks nobody
    expect(made[0].asked).toEqual(['AAA'])
    feed.stop()
    expect(set.at(-1)).toBeNull()
  })
})

describe('the drain', () => {
  it('Y5 runs a slice at a time behind the yield, and a new day ends it', async () => {
    const D = dayOf('day_regular.today.bin', 6 * 60)
    let yields = 0
    const g = gate()
    const d = await deviceOf(D, { g: { yieldTo: () => { yields++; return g.yieldTo() } } })
    const q0 = d.c.rollup.queued()
    expect(yields, 'the first slice ran, then it waits').toBeGreaterThan(0)
    expect(q0).toBeGreaterThan(0)
    d.c.rollup.reset()
    g.open()
    for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0))
    expect(d.c.rollup.queued()).toBe(0)
    expect(d.c.status().catchUps.at(-1).apply.drain.ms).not.toBeNull()
  })
})
