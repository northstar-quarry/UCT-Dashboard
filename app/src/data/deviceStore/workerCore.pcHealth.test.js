// @vitest-environment node
// THE LEADER LEAVES THE MEMBER'S COMPUTER HEALTHY (2026-12-08; workerCore SAVE_DATA / DOWNLOAD_QUIET_MS, engine.js M5b):
//   (a) a healthy PC gets everything, exactly as before: every main pack and every ext pack
//   (b) a PC whose free disk the host measured near the floor gets main and not ext; `info`.space says why
//   (c) the member's own Data Saver: main only, said in `info`.space.extOff; Data Saver off again: the rest comes
//   (d) a chart read pauses the pack download (the worker entry's DOWNLOAD_QUIET_MS)
import { describe, it, expect, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { createWorkerCore, DOWNLOAD_QUIET_MS } from './workerCore'
import { memoryIO } from './io'
import { createDeviceClient } from './client'
import { seedPackOf, synthBars } from './testing/fixtures'

const sha = (b) => createHash('sha256').update(b).digest('hex')
const GIB = 1024 ** 3
const BASE = 'https://x.test/seed/'
const MANIFEST = `${BASE}latest.json`
const settle = async (n = 60) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)) }
const B1 = '20261128T0131Z'
const rows = (tf, n, seed) => {
  const step = { '5': 300, '15': 900 }[tf]
  const last = Date.UTC(2026, 10, 27, 21, 0) / 1000 - step
  return synthBars(n, { step, seed, t0: last - (n - 1) * step })
}
function site() {
  const s = { manifest: { v: 1, kind: 'ffseed', build: B1, tfs: {}, ext: {} }, packs: {} }
  for (const tf of ['5', '15']) {
    const main = seedPackOf({ AAA: rows(tf, 300, 3) }, { tf, build: B1, asof: '2026-11-27' })
    const ext = seedPackOf({ SMALL: rows(tf, 300, 7) }, { tf, build: B1, asof: '2026-11-27' })
    s.packs[`${B1}/${tf}.ffs`] = main
    s.packs[`${B1}/ext/${tf}.ffs`] = ext
    s.manifest.tfs[tf] = { url: `${B1}/${tf}.ffs`, bytes: main.length, sha256: sha(main) }
    s.manifest.ext[tf] = { url: `${B1}/ext/${tf}.ffs`, bytes: ext.length, sha256: sha(ext) }
  }
  return s
}
function edgeOf(s) {
  const fetchFn = vi.fn(async (url) => {
    const u = String(url)
    if (u === MANIFEST) return new Response(JSON.stringify(s.manifest))
    const name = u.slice(BASE.length)
    return s.packs[name] ? new Response(s.packs[name]) : new Response('nope', { status: 404 })
  })
  fetchFn.packs = () => fetchFn.mock.calls.map((c) => String(c[0])).filter((u) => u !== MANIFEST)
    .map((u) => u.slice(BASE.length).split('/').slice(1).join('/').slice(0, -4))
  return fetchFn
}
function tab(disk, fetchFn, { conn = { value: null }, ...more } = {}) {
  const posted = []
  const waits = []
  const clock = { t: Date.UTC(2026, 10, 28, 2, 0) }
  const core = createWorkerCore({
    tabId: 'A', makeIO: async () => memoryIO(disk), fetchFn,
    post: (m) => posted.push(m), now: () => clock.t,
    jitterMs: 600_000, random: () => 0.5,
    wait: (ms) => new Promise((resolve) => { waits.push({ ms, resolve }) }),
    connection: () => conn.value,
    ...more,
    engineOpts: { now: () => clock.t, estimate: async () => ({ quota: 100 * GIB, usage: 0 }), ...(more.engineOpts || {}) },
  })
  let n = 0
  const ask = async (msg) => {
    const id = `A${++n}`
    await core.onMessage({ ...msg, id })
    return posted.find((m) => m.id === id)?.res
  }
  const ingest = async (extra = {}) => {
    await ask({ op: 'ingest', manifestUrl: MANIFEST, ...extra })
    await settle()
    for (const w of waits.splice(0)) w.resolve()
    return core.ingesting()
  }
  return { core, ask, ingest, clock }
}

describe('the leader leaves the member\'s computer healthy', () => {
  it('(a) a healthy PC: every main pack and every ext pack, nothing missing, nothing switched off', async () => {
    const edge = edgeOf(site())
    const A = tab(new Map(), edge)
    await A.ingest()
    expect(edge.packs()).toEqual(['5', '15', 'ext/5', 'ext/15'])
    const { space } = await A.ask({ op: 'info' })
    expect(space).toMatchObject({ packs: 4, diskKnown: false, disk: null, extOff: null, missing: [] })
    expect(space.bytes).toBeGreaterThan(0)
  })

  it('(a) ...and a healthy PC whose host measures its disk (the desktop app, 100 GB free): the same everything', async () => {
    const edge = edgeOf(site())
    const A = tab(new Map(), edge)
    await A.ingest({ disk: { free: 100e9, total: 512e9 } })
    expect(edge.packs()).toEqual(['5', '15', 'ext/5', 'ext/15'])
    expect((await A.ask({ op: 'info' })).space).toMatchObject({ packs: 4, diskKnown: true, missing: [] })
  })

  it('(b) free disk just over the main floor: the main packs come, the ext packs wait, and `space` says why', async () => {
    const edge = edgeOf(site())
    const A = tab(new Map(), edge)
    await A.ingest({ disk: { free: 2 * GIB + 2 ** 20, total: 128e9 } })
    expect(edge.packs()).toEqual(['5', '15'])
    const { space } = await A.ask({ op: 'info' })
    expect(space.packs).toBe(2)
    expect(space.disk).toMatchObject({ floor: 2 * GIB, extFloor: 3 * GIB })
    expect(space.missing).toEqual([
      expect.objectContaining({ tf: '5', ext: true, status: 'no-room', why: 'disk-floor' }),
      expect.objectContaining({ tf: '15', ext: true, status: 'no-room', why: 'disk-floor' }),
    ])
  })

  it('(b) ...the room comes back: the next ingest of the same browser brings the ext packs', async () => {
    const disk = new Map()
    const A = tab(disk, edgeOf(site()))
    await A.ingest({ disk: { free: 2 * GIB + 2 ** 20, total: 128e9 } })
    A.core.close()
    const edge2 = edgeOf(site())
    const B = tab(disk, edge2)
    await B.ingest({ disk: { free: 20e9, total: 128e9 } })
    expect(edge2.packs()).toEqual(['ext/5', 'ext/15'])
    expect((await B.ask({ op: 'info' })).space).toMatchObject({ packs: 4, missing: [] })
  })

  it('(c) Data Saver on: main only, said as `save-data`; off again: the next ingest brings the ext packs', async () => {
    const disk = new Map()
    const conn = { value: { saveData: true, effectiveType: '4g' } }
    const edge = edgeOf(site())
    const A = tab(disk, edge, { conn })
    await A.ingest()
    expect(edge.packs()).toEqual(['5', '15'])
    expect((await A.ask({ op: 'info' })).space).toMatchObject({ packs: 2, extOff: 'save-data' })
    conn.value = { saveData: false, effectiveType: '4g' }
    await A.ingest()
    expect(edge.packs()).toEqual(['5', '15', 'ext/5', 'ext/15'])
    expect((await A.ask({ op: 'info' })).space).toMatchObject({ packs: 4, extOff: null })
  })

  it('a slow link (2g) takes nothing away: every pack, one at a time', async () => {
    const edge = edgeOf(site())
    const A = tab(new Map(), edge, { conn: { value: { saveData: false, effectiveType: '2g' } } })
    await A.ingest()
    expect(edge.packs()).toEqual(['5', '15', 'ext/5', 'ext/15'])
  })

  it('(d) a chart read just asked pauses the pack download until the page is quiet (DOWNLOAD_QUIET_MS)', async () => {
    expect(DOWNLOAD_QUIET_MS).toBe(1500)
    const quiet = { t: 0 }
    const paused = []
    const edge = edgeOf(site())
    const A = tab(new Map(), edge, {
      downloadQuietMs: DOWNLOAD_QUIET_MS, quietClock: () => quiet.t,
      engineOpts: { pauseWait: async (ms) => { paused.push(ms); quiet.t += ms } },
    })
    await A.ask({ op: 'read', sym: 'AAA', tf: '5', urgent: true })   // the member's chart (the urgent lane), at quiet.t = 0
    await A.ingest()
    expect(edge.packs()).toEqual(['5', '15', 'ext/5', 'ext/15'])
    // paused 1.5 s in 100 ms steps, then never again (no read since)
    expect(paused).toHaveLength(15)
    expect(paused.every((ms) => ms === 100)).toBe(true)
  })

  it('(d) a BACKGROUND read (a list warm, not the member own ask) never pauses the download (review of #4332)', async () => {
    const quiet = { t: 0 }
    const paused = []
    const A = tab(new Map(), edgeOf(site()), {
      downloadQuietMs: DOWNLOAD_QUIET_MS, quietClock: () => quiet.t,
      engineOpts: { pauseWait: async (ms) => { paused.push(ms); quiet.t += ms } },
    })
    await A.ask({ op: 'read', sym: 'AAA', tf: '5' })
    await A.ask({ op: 'readMany', syms: ['AAA'], tf: '5' })
    await A.ingest()
    expect(paused).toEqual([])
  })

  it('(d) the page says which lane: an urgent read carries `urgent: true`, a background read does not', async () => {
    const w = { onmessage: null, onerror: null, posted: [], terminate: () => {} }
    w.postMessage = (m) => { w.posted.push(m) }
    const c = createDeviceClient({ makeWorker: () => w, afterPaint: () => {} })
    c.getBars('BG', 'D')
    c.getBars('FG', 'D', { urgent: true })
    const reads = w.posted.filter((m) => m.op === 'read')
    expect(reads.find((m) => m.sym === 'FG')).toMatchObject({ urgent: true })
    expect(reads.find((m) => m.sym === 'BG').urgent).toBeUndefined()
    c.dispose?.()
  })

  it('(d) CONTROL: a core made without downloadQuietMs (the tests\' fakes) never pauses', async () => {
    const paused = []
    const A = tab(new Map(), edgeOf(site()), { quietClock: () => 0, engineOpts: { pauseWait: async (ms) => { paused.push(ms) } } })
    await A.ask({ op: 'read', sym: 'AAA', tf: '5' })
    await A.ingest()
    expect(paused).toEqual([])
  })
})
