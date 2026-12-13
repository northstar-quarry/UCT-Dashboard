// @vitest-environment node
// ⭐ P5 (docs/charts/ROADMAP-100.md section 4, 2026-12-12): A "NO ROOM" ENDS WHEN THE ROOM IS BACK. A device that once
// found no room for the seed waited NO_ROOM_RETRY_MS (3 days) before it even read the manifest again, painting its
// old packs all that time. Now each manifest (re-)check the marker would stop measures the room first (no network):
//   (a) room still short: no manifest read (nothing at all is asked);
//   (b) room back at the next re-check: the marker goes and the manifest is read at once, the next build lands;
//   (c) still short at every re-check: the backoff (the record and its `until`) holds;
// and a refusal the DISK made (the estimate said yes) is never ended by the estimate (Chrome's quota is not the disk),
// only by the PC's own free disk measured after it (the desktop app). The `ds` field counts a held, blocked pack.
import { describe, it, expect, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { createWorkerCore } from './workerCore'
import { createDeviceEngine, NO_ROOM_RETRY_MS, HEADROOM_MARGIN_BYTES, DISK_REFUSAL_FIRST_RETRY_MS, diskRefusalRetryMs } from './engine'
import { memoryIO } from './io'
import { seedPackOf, synthBars } from './testing/fixtures'

const sha = (b) => createHash('sha256').update(b).digest('hex')
const MIN = 60_000
const MB = 1024 * 1024
const GIB = 1024 ** 3
const MANIFEST = 'https://x.test/seed/latest.json'

const fiveMinThrough = (day, n, seed) => {
  const [y, m, d] = day.split('-').map(Number)
  const last = Date.UTC(y, m - 1, d, 20, 55) / 1000
  return synthBars(n, { step: 300, seed, t0: last - (n - 1) * 300 })
}
const packFor = (asof, build) => seedPackOf({ AAA: fiveMinThrough(asof, 400, 3), BBB: fiveMinThrough(asof, 300, 4) }, { tf: '5', build, asof })
const manifestOf = (build, pack) => ({ v: 1, kind: 'ffseed', build, tfs: { '5': { url: `${build}/5.ffs`, bytes: pack.length, sha256: sha(pack) } } })

function edgeOf(site) {
  const fetchFn = vi.fn(async (url) => {
    const u = String(url)
    if (u === MANIFEST) return new Response(JSON.stringify(site.manifest))
    const name = u.slice('https://x.test/seed/'.length)
    return site.packs[name] ? new Response(site.packs[name]) : new Response('nope', { status: 404 })
  })
  fetchFn.manifests = () => fetchFn.mock.calls.filter((c) => String(c[0]) === MANIFEST).length
  fetchFn.packs = () => fetchFn.mock.calls.filter((c) => String(c[0]) !== MANIFEST).length
  return fetchFn
}
function tab(disk, fetchFn, clock, engineOpts = {}) {
  const posted = []
  const core = createWorkerCore({
    tabId: 'A', locks: null, makeChannel: null, makeIO: async () => memoryIO(disk), fetchFn,
    post: (m) => posted.push(m), now: () => clock.t, engineOpts: { now: () => clock.t, ...engineOpts },
  })
  const ask = async (msg) => {
    const id = Math.random()
    await core.onMessage({ ...msg, id })
    return posted.find((m) => m.id === id)?.res
  }
  return { core, ask }
}

/** A device holding build 1 of the 5m pack whose free quota then shrinks, so build 2 finds no room ('headroom'). */
async function heldThenShort() {
  const clock = { t: Date.UTC(2026, 10, 18, 23, 0) }
  const p1 = packFor('2026-11-18', '20261119T0131Z')
  const p2 = packFor('2026-11-19', '20261120T0131Z')
  const site = { manifest: manifestOf('20261119T0131Z', p1), packs: { '20261119T0131Z/5.ffs': p1, '20261120T0131Z/5.ffs': p2 } }
  const edge = edgeOf(site)
  const room = { free: 8 * GIB }
  const estimate = vi.fn(async () => ({ quota: 16 * GIB, usage: 16 * GIB - room.free }))
  const A = tab(new Map(), edge, clock, { estimate })
  await A.ask({ op: 'ingest', manifestUrl: MANIFEST })
  await A.core.ingesting()
  expect((await A.ask({ op: 'info' })).tfs['5'].build).toBe('20261119T0131Z')
  // the next evening: a nearly full disk, build 2 published
  site.manifest = manifestOf('20261120T0131Z', p2)
  clock.t = Date.UTC(2026, 10, 20, 2, 0)
  room.free = 100 * MB
  await A.ask({ op: 'ingest', manifestUrl: MANIFEST, recheck: true })
  await A.core.ingesting()
  const st = (await A.ask({ op: 'info' })).ingestState
  expect(st.noRoom).toMatchObject({ tf: '5', why: 'headroom', until: clock.t + NO_ROOM_RETRY_MS })
  expect(edge.packs()).toBe(1)                                             // build 2 was never downloaded
  return { clock, edge, room, estimate, A, p2, recordedUntil: st.noRoom.until }
}

describe('P5 a "no room" ends when the room is back', () => {
  it('(a) room still short at a re-check: the manifest is NOT read', async () => {
    const { clock, edge, A } = await heldThenShort()
    const manifests = edge.manifests()
    clock.t += 30 * MIN
    expect(await A.ask({ op: 'ingest', manifestUrl: MANIFEST, recheck: true })).toMatchObject({ status: 'no-room' })
    expect(edge.manifests()).toBe(manifests)
    expect(edge.packs()).toBe(1)
    A.core.close()
  })

  it('(b) room back at the next re-check: the manifest is read AT ONCE and the next build lands (not 3 days on)', async () => {
    const { clock, edge, room, A } = await heldThenShort()
    const manifests = edge.manifests()
    room.free = 4 * GIB                                                    // the member freed the disk
    clock.t += 30 * MIN                                                    // the next re-check, days before `until`
    expect(await A.ask({ op: 'ingest', manifestUrl: MANIFEST, recheck: true })).toEqual({ status: 'started' })
    await A.core.ingesting()
    expect(edge.manifests()).toBe(manifests + 1)
    const info = await A.ask({ op: 'info' })
    expect(info.tfs['5'].build).toBe('20261120T0131Z')
    expect(info.ingestState.noRoom).toBeNull()
    expect(info.space.roomBacks).toBe(1)
    A.core.close()
  })

  it('(b) ...and on the next PAGE LOAD too (the record read back from disk)', async () => {
    const clock = { t: Date.UTC(2026, 10, 18, 23, 0) }
    const p1 = packFor('2026-11-18', '20261119T0131Z')
    const site = { manifest: manifestOf('20261119T0131Z', p1), packs: { '20261119T0131Z/5.ffs': p1 } }
    const edge = edgeOf(site)
    const disk = new Map()
    const room = { free: 100 * MB }
    const estimate = async () => ({ quota: 16 * GIB, usage: 16 * GIB - room.free })
    const A = tab(disk, edge, clock, { estimate })
    await A.ask({ op: 'ingest', manifestUrl: MANIFEST })
    await A.core.ingesting()
    expect([edge.manifests(), edge.packs()]).toEqual([1, 0])
    A.core.close()
    room.free = 4 * GIB
    clock.t += 5 * MIN
    const B = tab(disk, edge, clock, { estimate })
    expect(await B.ask({ op: 'ingest', manifestUrl: MANIFEST })).toEqual({ status: 'started' })
    await B.core.ingesting()
    expect([edge.manifests(), edge.packs()]).toEqual([2, 1])
    expect((await B.ask({ op: 'info' })).tfs['5'].build).toBe('20261119T0131Z')
    B.core.close()
  })

  it('(c) still short at every re-check: the backoff holds (same record, same `until`, nothing asked)', async () => {
    const { clock, edge, room, estimate, A, recordedUntil } = await heldThenShort()
    const manifests = edge.manifests()
    const measured = estimate.mock.calls.length
    for (let i = 0; i < 6; i++) {
      room.free = 200 * MB + i * MB                                        // short of the pack plus the margin each time
      clock.t += 30 * MIN
      expect(await A.ask({ op: 'ingest', manifestUrl: MANIFEST, recheck: true })).toMatchObject({ status: 'no-room', until: recordedUntil })
    }
    expect(edge.manifests()).toBe(manifests)
    expect(edge.packs()).toBe(1)
    expect(estimate.mock.calls.length).toBe(measured + 6)                  // one measure per re-check, no loop
    const info = await A.ask({ op: 'info' })
    expect(info.ingestState.noRoom.until).toBe(recordedUntil)
    expect(info.space.roomBacks).toBe(0)
    // ...a browser that cannot tell (no estimate answer) holds it too
    estimate.mockImplementation(async () => null)
    clock.t += 30 * MIN
    expect(await A.ask({ op: 'ingest', manifestUrl: MANIFEST, recheck: true })).toMatchObject({ status: 'no-room' })
    expect(edge.manifests()).toBe(manifests)
    A.core.close()
  })

  it('the ds facts count the HELD pack whose next build cannot land, and stop once the room is back', async () => {
    const { clock, room, A } = await heldThenShort()
    expect(await A.ask({ op: 'ds' })).toMatchObject({ held: ['5'], noRoom: expect.arrayContaining(['5']) })
    room.free = 4 * GIB
    clock.t += 30 * MIN
    await A.ask({ op: 'ingest', manifestUrl: MANIFEST, recheck: true })
    await A.core.ingesting()
    expect((await A.ask({ op: 'ds' })).noRoom).toEqual([])
    A.core.close()
  })
})

describe('P5 a refusal the disk made', () => {
  const D0 = Date.UTC(2025, 0, 6) / 1000
  const ROWS = { AAA: synthBars(350, { seed: 1 }).map((r, i) => ({ ...r, t: D0 + i * 86400 })) }
  const T0 = Date.UTC(2026, 10, 18, 23, 0)
  /** An engine whose disk refuses the D pack's write (a quota refusal), the estimate saying there is room throughout. */
  async function refused() {
    const pack = seedPackOf(ROWS, { build: '20261119T2200Z' })
    const entry = { tf: 'D', url: 'u', bytes: pack.length, sha256: sha(pack), build: '20261119T2200Z' }
    const io = memoryIO(new Map())
    const full = { on: true }
    const open = io.open.bind(io)
    io.open = async (...a) => {
      const h = await open(...a)
      const write = h.write.bind(h)
      h.write = (...w) => { if (full.on) { full.refusals = (full.refusals || 0) + 1; const e = new Error('full'); e.name = 'QuotaExceededError'; throw e } return write(...w) }
      return h
    }
    const clock = { t: T0 }
    const fetchFn = vi.fn(async () => new Response(pack))
    const eng = createDeviceEngine({ now: () => clock.t, io, fetchFn, estimate: async () => ({ quota: 16 * GIB, usage: 1 * GIB }) })
    return { eng, entry, full, clock, fetchFn, pack }
  }

  it('in a browser (free disk unknown) the estimate never ends it: no download loop, the schedule holds', async () => {
    const { eng, entry, full, clock, fetchFn } = await refused()
    expect(await eng.ingest(entry)).toMatchObject({ status: 'no-room', why: 'write' })
    full.on = false
    const n = fetchFn.mock.calls.length
    clock.t += 30 * MIN
    expect(await eng.recheckRoom()).toBe(false)
    expect(await eng.ingest(entry)).toMatchObject({ status: 'no-room', why: 'write' })
    expect(fetchFn.mock.calls.length).toBe(n)
    clock.t = T0 + NO_ROOM_RETRY_MS                                        // ...and expires as before
    expect(await eng.ingest(entry)).toMatchObject({ status: 'ingested' })
  })

  it('the desktop app: a free-disk measure AFTER the refusal that holds the pack above the floor ends it', async () => {
    const { eng, entry, full, clock, fetchFn } = await refused()
    eng.setDisk({ free: 2.1 * GIB, total: 100 * GIB, at: 1 })
    expect(await eng.ingest(entry)).toMatchObject({ status: 'no-room' })
    full.on = false
    const n = fetchFn.mock.calls.length
    // the same (stale) measure, or one no larger than at the refusal: still blocked
    clock.t += 30 * MIN
    expect(await eng.recheckRoom()).toBe(false)
    eng.setDisk({ free: 2.1 * GIB, total: 100 * GIB, at: 2 })
    expect(await eng.recheckRoom()).toBe(false)
    expect(fetchFn.mock.calls.length).toBe(n)
    // the member freed a few GiB: the next ask downloads
    clock.t += 30 * MIN
    eng.setDisk({ free: 6 * GIB, total: 100 * GIB, at: 3 })
    expect(await eng.ingest(entry)).toMatchObject({ status: 'ingested' })
    expect(eng.ingestState().noRoom).toBeNull()
  })

  // ⭐ (P5 follow-up) the doubling backoff of a browser's disk refusals: 6 h, 12 h, 24 h, 48 h, then 72 h, per pack
  const H = 3_600_000
  /** Refuse once more at `clock.t` and answer the record's wait from then. */
  const refuseAgain = async ({ eng, entry, clock }) => {
    const r = await eng.ingest(entry)
    expect(r).toMatchObject({ status: 'no-room', why: 'write' })
    expect(r.until).toBe(eng.ingestBlocked('D').until)
    return r.until - clock.t
  }

  it('(a) the 2nd consecutive refusal waits 12 h, not 72 h (the 1st 6 h)', async () => {
    const ctx = await refused()
    expect(await refuseAgain(ctx)).toBe(6 * H)
    ctx.clock.t += 6 * H - 1
    const tries = ctx.full.refusals
    expect(await ctx.eng.ingest(ctx.entry)).toMatchObject({ status: 'no-room', why: 'write', until: T0 + 6 * H })   // the record, no try
    expect(ctx.full.refusals).toBe(tries)
    ctx.clock.t += 1
    expect(await refuseAgain(ctx)).toBe(12 * H)
    expect(ctx.full.refusals).toBeGreaterThan(tries)                       // the step's one try
    expect(ctx.eng.ingestState().strikes).toEqual({ D: 2 })
  })

  it('(b) a successful write of the pack resets its strikes: the next refusal waits 6 h again', async () => {
    const ctx = await refused()
    expect(await refuseAgain(ctx)).toBe(6 * H)
    ctx.clock.t += 6 * H
    expect(await refuseAgain(ctx)).toBe(12 * H)
    ctx.clock.t += 12 * H
    ctx.full.on = false
    expect(await ctx.eng.ingest(ctx.entry)).toMatchObject({ status: 'ingested' })
    expect(ctx.eng.ingestState().strikes).toEqual({})
    // the next build, the disk full again
    const pack2 = seedPackOf(ROWS, { build: '20261120T2200Z' })
    ctx.fetchFn.mockImplementation(async () => new Response(pack2))
    ctx.full.on = true
    ctx.clock.t += 24 * H
    const entry2 = { tf: 'D', url: 'u2', bytes: pack2.length, sha256: sha(pack2), build: '20261120T2200Z' }
    expect(await refuseAgain({ ...ctx, entry: entry2 })).toBe(6 * H)
  })

  it('(c) capped at NO_ROOM_RETRY_MS (72 h) from the 5th refusal on', async () => {
    const ctx = await refused()
    const waits = []
    for (let i = 0; i < 6; i++) { const w = await refuseAgain(ctx); waits.push(w / H); ctx.clock.t += w }
    expect(waits).toEqual([6, 12, 24, 48, 72, 72])
    expect(diskRefusalRetryMs(50)).toBe(NO_ROOM_RETRY_MS)
    expect(DISK_REFUSAL_FIRST_RETRY_MS).toBe(6 * H)
  })

  it('the desktop app (free disk known) keeps the flat NO_ROOM_RETRY_MS: its measure ends the record instead', async () => {
    const ctx = await refused()
    ctx.eng.setDisk({ free: 50 * GIB, total: 100 * GIB, at: 1 })
    expect(await refuseAgain(ctx)).toBe(NO_ROOM_RETRY_MS)
    expect(ctx.eng.ingestState().strikes).toEqual({})
  })

  it('CONTROL: the numbers this file leans on', () => {
    expect(NO_ROOM_RETRY_MS).toBe(3 * 24 * 3_600_000)
    expect(HEADROOM_MARGIN_BYTES).toBe(256 * MB)
  })
})
