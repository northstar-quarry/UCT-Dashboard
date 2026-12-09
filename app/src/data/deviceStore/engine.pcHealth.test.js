// @vitest-environment node
// THE STORE LEAVES THE MEMBER'S COMPUTER HEALTHY (2026-12-08, owner: "users have all of it ideally, but make sure they
// have the space and can handle it on their PCs"). engine.js M5 / M5b:
//   - where the PC's real free disk is known (setDisk: the desktop host), no download leaves less than Chrome's own
//     "should remain available" (min(2 GiB, 10% of the disk)); an ext pack needs 1 GiB more; under the main floor the
//     held ext packs go first, main stays; a floor refusal records nothing, so the full set comes back with the room
//   - a main pack whose write the disk refuses takes the ext packs' room and tries once more (main wins)
//   - unknown free disk (every browser) changes nothing
//   - a pack download stops reading its body while the page is busy (a chart read), bounded, and always finishes
// The numbers are LITERALS here, pinned against the engine's exports.
import { describe, it, expect, vi } from 'vitest'
import { createHash } from 'node:crypto'
import * as E from './engine'
import { memoryIO } from './io'
import { seedPackOf, synthBars } from './testing/fixtures'

const { createDeviceEngine } = E
const sha = (b) => createHash('sha256').update(b).digest('hex')
const MB = 1024 * 1024
const GIB = 1024 * MB
const DAYMS = 24 * 3_600_000
const T0 = Date.UTC(2026, 10, 18, 23, 0)

const packOf = (seed, build, tf = '5') => seedPackOf({ [`S${seed}`]: synthBars(200, { step: 300, seed }) }, { tf, build })
/** A build's manifest: a main and an ext pack of timeframe 5, and the files to serve. */
function buildOf(build, n) {
  const main = packOf(n, build)
  const ext = packOf(n + 50, build)
  const files = { [`${build}/5`]: main, [`${build}/x5`]: ext }
  const manifest = { v: 1, kind: 'ffseed', build, tfs: { 5: { url: `${build}/5`, bytes: main.length, sha256: sha(main) } },
    ext: { 5: { url: `${build}/x5`, bytes: ext.length, sha256: sha(ext) } } }
  return { main, ext, files, manifest }
}
/** A fetch serving `files` in 1 KB chunks; `inFlight.max` the most bodies open at once. */
function edgeOf(...sets) {
  const files = Object.assign({}, ...sets)
  const inFlight = { now: 0, max: 0 }
  const fetchFn = vi.fn(async (url) => {
    const bytes = files[url]
    if (!bytes) return new Response('nope', { status: 404 })
    const chunks = []
    for (let i = 0; i < bytes.length; i += 1024) chunks.push(bytes.slice(i, Math.min(bytes.length, i + 1024)))
    inFlight.now++
    inFlight.max = Math.max(inFlight.max, inFlight.now)
    let open = true
    const end = () => { if (open) { open = false; inFlight.now-- } }
    return new Response(new ReadableStream({ pull(ctl) { if (chunks.length) ctl.enqueue(chunks.shift()); else { end(); ctl.close() } }, cancel: end }))
  })
  fetchFn.inFlight = inFlight
  fetchFn.urls = () => fetchFn.mock.calls.map((c) => String(c[0]))
  return fetchFn
}
const big = async () => ({ quota: 100 * GIB, usage: 0 })   // the origin's quota never says no here

describe('the numbers', () => {
  it('floor 2 GiB or 10% of a smaller disk, ext 1 GiB more; a pause at most 10 s in 100 ms steps', () => {
    expect(E.DISK_FLOOR_BYTES).toBe(2 * GIB)
    expect(E.DISK_FLOOR_RATIO).toBe(0.1)
    expect(E.EXT_FLOOR_EXTRA_BYTES).toBe(GIB)
    expect(E.diskFloorOf(128e9)).toBe(2 * GIB)
    expect(E.diskFloorOf(128e9, true)).toBe(3 * GIB)
    expect(E.diskFloorOf(16e9)).toBe(1.6e9)
    expect(E.diskFloorOf(null)).toBe(2 * GIB)
    expect(E.DOWNLOAD_PAUSE_MAX_MS).toBe(10_000)
    expect(E.DOWNLOAD_PAUSE_STEP_MS).toBe(100)
  })
})

describe('M5b the PC\'s free disk, where it is known', () => {
  it('a healthy PC (100 GB free): everything, exactly as with an unknown disk', async () => {
    const B = buildOf('b1', 1)
    const eng = createDeviceEngine({ now: () => T0, io: memoryIO(new Map()), fetchFn: edgeOf(B.files), estimate: big })
    eng.setDisk({ free: 100e9, total: 512e9 })
    const out = await eng.ingestAll(B.manifest)
    expect(out.map((r) => [r.tf, !!r.ext, r.status])).toEqual([['5', false, 'ingested'], ['5', true, 'ingested']])
    expect(eng.space()).toMatchObject({ packs: 2, bytes: B.main.length + B.ext.length, diskKnown: true, lastRoom: { verdict: 'ok' } })
  })

  it('unknown free disk (a browser): everything, nothing refused, `disk` null in the diagnostics', async () => {
    const B = buildOf('b1', 1)
    const eng = createDeviceEngine({ now: () => T0, io: memoryIO(new Map()), fetchFn: edgeOf(B.files), estimate: big })
    const out = await eng.ingestAll(B.manifest)
    expect(out.map((r) => r.status)).toEqual(['ingested', 'ingested'])
    expect(eng.space()).toMatchObject({ packs: 2, disk: null, diskKnown: false })
  })

  it('under the main floor: no pack, nothing on disk, NO record (the next ingest measures again); room back: everything', async () => {
    const B = buildOf('b1', 1)
    const edge = edgeOf(B.files)
    const eng = createDeviceEngine({ now: () => T0, io: memoryIO(new Map()), fetchFn: edge, estimate: big })
    eng.setDisk({ free: 2 * GIB + B.main.length - 1, total: 128e9 })
    const out = await eng.ingestAll(B.manifest)
    expect(out).toEqual([expect.objectContaining({ tf: '5', status: 'no-room', why: 'disk-floor', floor: 2 * GIB, need: B.main.length + 2 * GIB })])
    expect(edge).not.toHaveBeenCalled()
    expect(eng.ingestBlocked()).toBeNull()
    expect(eng.ingestState().noRoom).toBeNull()
    expect(eng.space().lastRoom).toMatchObject({ verdict: 'disk-floor', floor: 2 * GIB })
    // CONTROL: exactly the floor left is enough; the member freed space: the next ingest brings the whole set
    eng.setDisk({ free: 2 * GIB + B.main.length + GIB + B.ext.length, total: 128e9 })
    expect((await eng.ingestAll(B.manifest)).map((r) => r.status)).toEqual(['ingested', 'ingested'])
  })

  it('room for main, not for ext: main comes, ext waits for the room without a record; it comes once the room does', async () => {
    const B = buildOf('b1', 1)
    const eng = createDeviceEngine({ now: () => T0, io: memoryIO(new Map()), fetchFn: edgeOf(B.files), estimate: big })
    eng.setDisk({ free: 2 * GIB + B.main.length + GIB / 2, total: 128e9 })
    const out = await eng.ingestAll(B.manifest)
    expect(out.map((r) => [!!r.ext, r.status, r.why ?? null])).toEqual([[false, 'ingested', null], [true, 'no-room', 'disk-floor']])
    expect(eng.info().tfs['5']).toBeTruthy()
    expect(eng.info().ext['5']).toBeUndefined()
    expect(eng.ingestState().packNoRoom).toEqual({})
    eng.setDisk({ free: 4 * GIB, total: 128e9 })
    expect((await eng.ingestAll(B.manifest)).map((r) => [!!r.ext, r.status])).toEqual([[false, 'current'], [true, 'ingested']])
  })

  it('the downloads of one ingest count against the measure (a later file sees less room)', async () => {
    const B = buildOf('b1', 1)
    const eng = createDeviceEngine({ now: () => T0, io: memoryIO(new Map()), fetchFn: edgeOf(B.files), estimate: big })
    // room for each file alone past the ext floor, not for both
    eng.setDisk({ free: 3 * GIB + B.ext.length + B.main.length - 1, total: 128e9 })
    expect((await eng.ingestAll(B.manifest)).map((r) => r.status)).toEqual(['ingested', 'no-room'])
  })

  it('the free disk fell under the main floor: the held ext packs go, main stays; after the usual retry period, with room, they come back', async () => {
    const B = buildOf('b1', 1)
    const disk = new Map()
    let t = T0
    const eng = createDeviceEngine({ now: () => t, io: memoryIO(disk), fetchFn: edgeOf(B.files), estimate: big })
    expect((await eng.ingestAll(B.manifest)).map((r) => r.status)).toEqual(['ingested', 'ingested'])
    eng.setDisk({ free: 2 * GIB - 1, total: 128e9 })
    const out = await eng.ingestAll(B.manifest)
    expect(out.map((r) => [!!r.ext, r.status])).toEqual([[false, 'current'], [true, 'no-room']])
    expect(eng.info().tfs['5'].build).toBe('b1')
    expect(eng.info().ext['5']).toBeUndefined()
    expect([...disk.keys()].filter((n) => n.startsWith('x5.'))).toEqual([])
    expect(eng.ingestState().packNoRoom.x5).toMatchObject({ why: 'main', for: 'disk', until: T0 + 3 * DAYMS })
    // never a one-way downgrade: the record expires on schedule and the next ingest with room brings the ext pack
    t = T0 + 3 * DAYMS
    eng.setDisk({ free: 50e9, total: 128e9 })
    expect((await eng.ingestAll(B.manifest)).map((r) => [!!r.ext, r.status])).toEqual([[false, 'current'], [true, 'ingested']])
  })

  it('a main pack short of the floor takes the ext packs\' room first (main wins)', async () => {
    const B1 = buildOf('b1', 1)
    const B2 = buildOf('b2', 2)
    const eng = createDeviceEngine({ now: () => T0, io: memoryIO(new Map()), fetchFn: edgeOf(B1.files, B2.files), estimate: big })
    await eng.ingestAll(B1.manifest)
    // one byte short of 2 GiB after the new main pack (still over the floor now: nothing is dropped up front)
    eng.setDisk({ free: 2 * GIB + B2.main.length - 1, total: 128e9 })
    const out = await eng.ingestAll(B2.manifest)
    expect(out[0]).toMatchObject({ tf: '5', status: 'ingested', build: 'b2' })
    expect(eng.info().ext['5']).toBeUndefined()
    expect(eng.ingestState().packNoRoom.x5).toMatchObject({ why: 'main', for: '5' })
  })
})

/** memoryIO whose FIRST open of `name` refuses its second write as a full disk does; every later open writes. */
function refuseOnce(disk, name) {
  const io = memoryIO(disk)
  const open = io.open.bind(io)
  let opened = 0
  io.open = async (n, o) => {
    const h = await open(n, o)
    if (n !== name || ++opened > 1) return h
    let k = 0
    return { ...h, write(u8, at) { if (++k <= 1) return h.write(u8, at); throw new DOMException('The quota has been exceeded.', 'QuotaExceededError') } }
  }
  return io
}

describe('M5 main wins on a refused write', () => {
  it('the disk refuses the new main pack while ext packs are held: they go, main is tried once more and lands, no "no room"', async () => {
    const B1 = buildOf('b1', 1)
    const B2 = buildOf('b2', 2)
    const disk = new Map()
    const edge = edgeOf(B1.files, B2.files)
    const eng = createDeviceEngine({ now: () => T0, io: refuseOnce(disk, '5.2.pack'), fetchFn: edge, estimate: big })
    await eng.ingestAll(B1.manifest)
    expect(eng.info().ext['5'].build).toBe('b1')
    const r = await eng.ingest({ tf: '5', build: 'b2', ...B2.manifest.tfs[5] })
    expect(r).toMatchObject({ tf: '5', status: 'ingested', build: 'b2' })
    expect(eng.info().ext['5']).toBeUndefined()
    expect(eng.ingestState().noRoom).toBeNull()
    expect(eng.ingestBlocked()).toBeNull()
    expect(eng.ingestState().packNoRoom.x5).toMatchObject({ why: 'main', for: '5' })
    expect(edge.urls().filter((u) => u === 'b2/5')).toHaveLength(2)
  })

  it('CONTROL: no ext pack held, the refusal stands as before ("no room", one try)', async () => {
    const B2 = buildOf('b2', 2)
    const disk = new Map()
    const edge = edgeOf(B2.files)
    const eng = createDeviceEngine({ now: () => T0, io: refuseOnce(disk, '5.1.pack'), fetchFn: edge, estimate: big })
    const r = await eng.ingest({ tf: '5', build: 'b2', ...B2.manifest.tfs[5] })
    expect(r).toMatchObject({ tf: '5', status: 'no-room', why: 'write' })
    expect(eng.ingestBlocked()).toMatchObject({ status: 'no-room', why: 'write' })
    expect(edge).toHaveBeenCalledTimes(1)
  })
})

describe('a pack download yields the connection to the charts', () => {
  it('while the page is busy the body is not read; it reads on once the page is quiet', async () => {
    const B = buildOf('b1', 1)
    let busyFor = 5
    const order = []
    const waits = []
    const eng = createDeviceEngine({ now: () => T0, io: memoryIO(new Map()), fetchFn: edgeOf(B.files), estimate: big,
      busy: () => { const b = busyFor > 0; if (b) busyFor--; order.push(b ? 'busy' : 'quiet'); return b },
      pauseWait: async (ms) => { waits.push(ms) } })
    expect(await eng.ingest({ tf: '5', build: 'b1', ...B.manifest.tfs[5] })).toMatchObject({ status: 'ingested' })
    expect(waits).toEqual([100, 100, 100, 100, 100])
    expect(order.slice(0, 6)).toEqual(['busy', 'busy', 'busy', 'busy', 'busy', 'quiet'])
  })

  it('a page busy for ever: every pause ends after 10 s (100 steps), and the download still finishes', async () => {
    const B = buildOf('b1', 1)
    let waited = 0
    const eng = createDeviceEngine({ now: () => T0, io: memoryIO(new Map()), fetchFn: edgeOf(B.files), estimate: big,
      busy: () => true, pauseWait: async () => { waited++ } })
    expect(await eng.ingest({ tf: '5', build: 'b1', ...B.manifest.tfs[5] })).toMatchObject({ status: 'ingested' })
    const reads = Math.ceil(B.main.length / 1024) + 1   // every chunk, and the read that ends the body
    expect(waited).toBe(reads * 100)
  })

  it('every file of a whole first visit: one download at a time, each `priority: low`, `cache: no-store`', async () => {
    const B = buildOf('b1', 1)
    const F = seedPackOf({ AAA: synthBars(300, { step: 900, seed: 3, t0: 1_793_999_700 }) }, { tf: '15', build: 'b1' })
    const edge = edgeOf(B.files, { 'b1/15': F })
    const manifest = { ...B.manifest, tfs: { ...B.manifest.tfs, 15: { url: 'b1/15', bytes: F.length, sha256: sha(F) } } }
    const eng = createDeviceEngine({ now: () => T0, io: memoryIO(new Map()), fetchFn: edge, estimate: big })
    expect((await eng.ingestAll(manifest)).map((r) => r.status)).toEqual(['ingested', 'ingested', 'ingested'])
    expect(edge.inFlight.max).toBe(1)
    for (const [, init] of edge.mock.calls) expect(init).toMatchObject({ priority: 'low', cache: 'no-store' })
  })
})

describe('review of #4332', () => {
  const dailyRows = (n, seed) => {
    const out = []
    for (let t = Date.UTC(2025, 0, 6) / 1000; out.length < n; t += 86400) { const wd = new Date(t * 1000).getUTCDay(); if (wd !== 0 && wd !== 6) out.push(t) }
    return synthBars(n, { seed }).map((r, i) => ({ ...r, t: out[i] }))
  }
  /** memoryIO whose every open of `name` refuses its second write as a full disk does. */
  function refuseAlways(disk, name) {
    const io = memoryIO(disk)
    const open = io.open.bind(io)
    io.open = async (n, o) => {
      const h = await open(n, o)
      if (n !== name) return h
      let k = 0
      return { ...h, write(u8, at) { if (++k <= 1) return h.write(u8, at); throw new DOMException('The quota has been exceeded.', 'QuotaExceededError') } }
    }
    return io
  }

  it('1. a STORED "no room" is never retried: D refused once, x5 lands; the next ingest neither refetches D nor drops x5', async () => {
    const B = buildOf('b1', 1)
    const D = seedPackOf({ AAA: dailyRows(300, 3) }, { tf: 'D', build: 'b1' })
    const edge = edgeOf(B.files, { 'b1/D': D })
    const manifest = { ...B.manifest, tfs: { ...B.manifest.tfs, D: { url: 'b1/D', bytes: D.length, sha256: sha(D) } } }
    let t = T0
    const eng = createDeviceEngine({ now: () => t, io: refuseAlways(new Map(), 'D.1.pack'), fetchFn: edge, estimate: big })
    const first = await eng.ingestAll(manifest)
    expect(first.map((r) => [r.tf, !!r.ext, r.status])).toEqual([['5', false, 'ingested'], ['D', false, 'no-room'], ['5', true, 'ingested']])
    const dFetches = edge.urls().filter((u) => u === 'b1/D').length
    t = T0 + 3_600_000
    const second = await eng.ingestAll(manifest)
    expect(second.map((r) => [r.tf, !!r.ext, r.status])).toEqual([['5', false, 'current'], ['D', false, 'no-room'], ['5', true, 'current']])
    expect(edge.urls().filter((u) => u === 'b1/D')).toHaveLength(dFetches)
    expect(eng.info().ext['5'].build).toBe('b1')
    expect(eng.ingestState().packNoRoom).toEqual({})
    expect(eng.ingestBlocked('D')).toMatchObject({ status: 'no-room', why: 'write' })
  })

  it.each([['null', null], ['empty string', ''], ['false', false], ['a numeric string', '5000000000'], ['undefined', undefined], ['NaN', NaN], ['negative', -1], ['no object', null]])(
    '2. setDisk with free = %s is an UNKNOWN disk: nothing is evicted, nothing refused', async (_, free) => {
      const B = buildOf('b1', 1)
      const eng = createDeviceEngine({ now: () => T0, io: memoryIO(new Map()), fetchFn: edgeOf(B.files), estimate: big })
      expect((await eng.ingestAll(B.manifest)).map((r) => r.status)).toEqual(['ingested', 'ingested'])
      eng.setDisk(_ === 'no object' ? free : { free, total: 128e9 })
      expect(eng.space()).toMatchObject({ disk: null, diskKnown: false })
      expect((await eng.ingestAll(B.manifest)).map((r) => r.status)).toEqual(['current', 'current'])
      expect(eng.info().ext['5'].build).toBe('b1')
    })

  it('2. CONTROL: a real 0 (a full disk) is known, and the ext packs go', async () => {
    const B = buildOf('b1', 1)
    const eng = createDeviceEngine({ now: () => T0, io: memoryIO(new Map()), fetchFn: edgeOf(B.files), estimate: big })
    await eng.ingestAll(B.manifest)
    eng.setDisk({ free: 0, total: 128e9 })
    expect(eng.space().diskKnown).toBe(true)
    await eng.ingestAll(B.manifest)
    expect(eng.info().ext['5']).toBeUndefined()
  })

  it('4. a download that throws gives its room back: a later file of the same ingest sees it', async () => {
    const B = buildOf('b1', 1)
    const bad = { url: 'b1/15-missing', bytes: 8192, sha256: 'a'.repeat(64) }   // the edge answers 404: the ingest throws
    const manifest = { ...B.manifest, tfs: { ...B.manifest.tfs, 15: bad } }
    const eng = createDeviceEngine({ now: () => T0, io: memoryIO(new Map()), fetchFn: edgeOf(B.files), estimate: big })
    // room for main 5 + ext 5 past the ext floor, and NOT for those plus the 15 pack that never landed
    eng.setDisk({ free: 3 * GIB + B.main.length + B.ext.length + bad.bytes - 1, total: 128e9 })
    const out = await eng.ingestAll(manifest)
    expect(out.map((r) => [r.tf, !!r.ext, r.status])).toEqual([['5', false, 'ingested'], ['15', false, 'error'], ['5', true, 'ingested']])
  })
})
