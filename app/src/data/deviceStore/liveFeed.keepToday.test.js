// @vitest-environment node
// TODAY'S FRAMES KEPT ACROSS A RELOAD (lib/minuteFrames/dayKeep.js): who may write them, what empties them, and the switch.
//   F1 the feed keeps ONE, handed to each consumer; a replaced or stopped consumer reads and writes none of it
//   F2 (red first) a re-sync empties it, except one for a new seed (the frames are right, the tickers changed)
//   F3 stopping the feed lets the file go
//   F4 the worker: kept only when the page says so, by whichever tab asks; otherwise what an earlier page kept is removed
//   F6 a bar pack short of room takes it first, whether this page keeps it or an earlier one did
//   F5 the page says so only when its switch is '1'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { createHash } from 'node:crypto'
import { createLiveFeed } from './liveFeed'
import { createWorkerCore } from './workerCore'
import { createDeviceClient, KEEP_TODAY_KEY } from './client'
import { memoryIO } from './io'
import { seedPackOf, synthBars } from './testing/fixtures'
import { KEEP_FILE } from '../../lib/minuteFrames/dayKeep'

const settle = async (n = 60) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)) }
const overlayOf = () => ({ sink: { upsert() {}, stale() {}, reset() {}, gap() {}, frameDone() {} }, clear: vi.fn(), state: () => ({}) })
function consumers() {
  const made = []
  const load = () => ({ createMinuteFrameConsumer: (opts) => { const c = { opts, start() {}, stop() {}, syncNow: async () => {}, status: () => ({}) }; made.push(c); return c } })
  return { made, load }
}
const keepOf = () => ({ open: vi.fn(async () => new Uint8Array(3)), cut: vi.fn(), add: vi.fn(), repairedAt: vi.fn(), drop: vi.fn(), close: vi.fn(), status: () => ({ day: 'D' }) })

describe('the feed', () => {
  it('F1 one for the feed: only the consumer in force reads or writes it', async () => {
    const { made, load } = consumers()
    const keep = keepOf()
    const feed = createLiveFeed({ overlay: overlayOf(), load, keep })
    await feed.start()
    const a = made[0].opts.keep
    expect(await a.open('D', 0)).toHaveLength(3)
    a.add('D', { seq: 1 }, 'x'); a.cut('D', 1, 2); a.repairedAt('D', 7)
    expect([keep.add, keep.cut, keep.repairedAt].map((f) => f.mock.calls)).toEqual([[['D', { seq: 1 }, 'x']], [['D', 1, 2]], [['D', 7]]])
    expect(feed.resync('seed', { force: true })).toBe(true)
    const b = made[1].opts.keep
    a.add('D', { seq: 2 }, 'y'); a.cut('D', 3, 4); a.repairedAt('D', 8)
    expect(await a.open('D', 0)).toBe(null)
    expect(keep.add).toHaveBeenCalledTimes(1); expect(keep.cut).toHaveBeenCalledTimes(1); expect(keep.repairedAt).toHaveBeenCalledTimes(1); expect(keep.open).toHaveBeenCalledTimes(1)
    b.add('D', { seq: 2 }, 'z')
    expect(keep.add).toHaveBeenCalledTimes(2)
    feed.stop()
    b.add('D', { seq: 3 }, 'z')
    expect(keep.add).toHaveBeenCalledTimes(2)
    expect(feed.status().keep).toEqual({ day: 'D' })
  })

  it('F2 a re-sync empties it, except one for a new seed', async () => {
    const { load } = consumers()
    const keep = keepOf()
    const feed = createLiveFeed({ overlay: overlayOf(), load, keep })
    await feed.start()
    feed.resync('seed', { force: true })
    expect(keep.drop).not.toHaveBeenCalled()
    for (const why of ['not-received', 'link-mismatch', 'repair', 'manual']) feed.resync(why, { force: true })
    expect(keep.drop.mock.calls.map((c) => c[0])).toEqual(['not-received', 'link-mismatch', 'repair', 'manual'])
  })

  it('F3 stopping lets the file go; without one the feed is what it was', async () => {
    const { made, load } = consumers()
    const keep = keepOf()
    const feed = createLiveFeed({ overlay: overlayOf(), load, keep })
    await feed.start(); feed.stop()
    expect(keep.close).toHaveBeenCalledTimes(1)
    const bare = createLiveFeed({ overlay: overlayOf(), load })
    await bare.start()
    expect(made[1].opts.keep).toBe(null)
    expect(bare.resync('manual', { force: true })).toBe(true)
    bare.stop()
    expect('keep' in bare.status()).toBe(false)
  })
})

describe('the worker', () => {
  const B1 = '20261128T0131Z', BASE = 'https://x.test/seed/', MANIFEST = `${BASE}latest.json`
  const rows = synthBars(300, { step: 900, seed: 3, t0: Date.UTC(2026, 10, 27, 21, 0) / 1000 - 900 - 299 * 900 })
  const pack = seedPackOf({ AAA: rows }, { tf: '15', build: B1, asof: '2026-11-27' })
  const manifest = { v: 1, kind: 'ffseed', build: B1, tfs: { '15': { url: `${B1}/15.ffs`, bytes: pack.length, sha256: createHash('sha256').update(pack).digest('hex') } } }
  const fetchFn = async (url) => (String(url) === MANIFEST ? new Response(JSON.stringify(manifest)) : String(url).endsWith('.ffs') ? new Response(pack) : new Response('', { status: 404 }))
  function rig({ estimate = async () => ({ quota: 1e12, usage: 0 }) } = {}) {
    const { made, load } = consumers()
    const disk = memoryIO()
    const posted = []
    const t = Date.UTC(2026, 10, 28, 2, 0)
    const core = createWorkerCore({ tabId: 'A', makeIO: async () => disk, fetchFn, post: (m) => posted.push(m), now: () => t, engineOpts: { now: () => t, estimate }, liveOpts: { load }, jitterMs: 0 })
    let n = 0
    const ask = async (msg) => { const id = `A${++n}`; await core.onMessage({ ...msg, id }); return posted.find((m) => m.id === id)?.res }
    const seeded = async () => { await ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['15'] }); await core.ingesting(); await settle(); const h = await disk.open(KEEP_FILE, { create: true }); h.write(new Uint8Array(40), 0); h.close() }
    return { core, ask, seeded, made, disk }
  }

  it('F4 kept only when the page says so; otherwise what was kept is removed', async () => {
    const on = rig()
    await on.seeded()
    await on.ask({ op: 'live', visible: true, atOpen: true, keepToday: true })
    await settle()
    expect(on.made.length, 'NON-VACUITY: the feed runs').toBe(1)
    expect(await on.made[0].opts.keep.open('2026-11-27', 0)).toBe(null)
    expect(on.disk.files.get(KEEP_FILE)).toMatchObject({ open: true, size: 24 })
    on.core.close()
    expect(on.disk.files.get(KEEP_FILE).open).toBe(false)

    const off = rig()
    await off.seeded()
    await off.ask({ op: 'live', visible: true, atOpen: true })
    await settle()
    expect(off.made.length).toBe(1)
    expect(off.made[0].opts.keep).toBe(null)
    expect(off.disk.files.has(KEEP_FILE)).toBe(false)
    off.core.close()
  })

  it('F4b no room on the disk: nothing is kept', async () => {
    let usage = 0
    const r = rig({ estimate: async () => ({ quota: 1e9, usage }) })
    await r.seeded()
    usage = 9e8
    const h = await r.disk.open(KEEP_FILE); h.truncate(0); h.close()
    await r.ask({ op: 'live', visible: true, atOpen: true, keepToday: true })
    await settle()
    const k = r.made[0]?.opts.keep
    if (k) await k.open('2026-11-27', 0)
    expect(k, 'NON-VACUITY: the feed runs').toBeTruthy()
    expect(r.core.feed().status().keep.off).toBe('no-room')
    r.core.close()
  })

  for (const keepToday of [true, false]) {
    it(`F6 a pack short of room takes the file's (the switch ${keepToday ? 'on' : 'off, left by an earlier page'})`.slice(0, 80), async () => {
      const r = rig()
      await r.seeded()
      if (keepToday) {
        await r.ask({ op: 'live', visible: true, atOpen: true, keepToday })
        await settle()
        await r.made[0].opts.keep.open('2026-11-27', 0)
        expect((await r.ask({ op: 'liveTiming' })).keep, 'the sweep reads it').toMatchObject({ off: null, taking: true })
      }
      expect(r.disk.files.has(KEEP_FILE)).toBe(true)
      r.core.engine().setDisk({ free: 1, total: 128e9 })
      await r.core.engine().ingestAll(manifest)
      expect(r.disk.files.has(KEEP_FILE)).toBe(false)
      if (keepToday) expect((await r.ask({ op: 'liveTiming' })).keep).toMatchObject({ off: 'no-room', taking: false })
      r.core.close()
    })
  }
})

describe('the page', () => {
  afterEach(() => { vi.unstubAllGlobals() })
  function asks(stored) {
    const ls = { getItem: (k) => (k === KEEP_TODAY_KEY ? stored : null), setItem() {}, removeItem() {} }
    vi.stubGlobal('localStorage', ls)
    const w = { posted: [], postMessage(m) { w.posted.push(m) }, terminate() {} }
    const c = createDeviceClient({ makeWorker: () => w, manifestUrl: () => 'https://x.test/m.json', afterPaint: (fn) => fn(), idle: (fn) => fn(), visible: () => true,
      onVisibilityChange: () => {}, setIntervalFn: () => 1, clearIntervalFn: () => {}, storage: null, noteFiles: () => {}, killed: () => false })
    c.start()
    return w.posted.filter((m) => m.op === 'live').map((m) => m.keepToday ?? null)
  }
  it('F5 says so only when its switch is 1: off by default', () => {
    expect(asks('1')).toEqual([true, true])
    expect(asks(null)).toEqual([null, null])
    expect(asks('0')).toEqual([null, null])
  })
})
