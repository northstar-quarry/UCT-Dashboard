// @vitest-environment node
// THE FIRST SEED OF A TIMEFRAME ON SCREEN SKIPS THE DOWNLOAD JITTER (2026-12-04; workerCore DOWNLOAD_JITTER_MS). A new
// browser held no device copy for up to ten minutes. A timeframe the page names as on screen (the ask's `inView`), of
// which the engine holds NO generation, downloads at once and first (D by its own, narrower rule: workerCore.firstSeedD
// .test.js); everything else waits the jitter as ruled 2026-11-28: the other timeframes, a newer build of a held one, an ask that names nothing. One ingest at a time,
// whichever tab asks; "no room" still blocks.
import { describe, it, expect, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { createWorkerCore } from './workerCore'
import { memoryIO } from './io'
import { FIRST_SEED_TFS, FILE_TFS } from './tfs'
import { seedPackOf, synthBars } from './testing/fixtures'

const sha = (b) => createHash('sha256').update(b).digest('hex')
const BASE = 'https://x.test/seed/'
const MANIFEST = `${BASE}latest.json`
const settle = async (n = 40) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)) }

const STEP = { '5': 300, '15': 900, D: 86400 }
const rowsThrough = (tf, day, n, seed) => {
  const [y, m, d] = day.split('-').map(Number)
  const last = tf === 'D' ? Date.UTC(y, m - 1, d) / 1000 : Date.UTC(y, m - 1, d, 21, 0) / 1000 - STEP[tf]
  return synthBars(n, { step: STEP[tf], seed, t0: last - (n - 1) * STEP[tf] })
}
/** A site publishing D, 5 and 15 packs of one build. */
function siteOf(build, asof, tfs = ['D', '5', '15']) {
  const site = { manifest: { v: 1, kind: 'ffseed', build, tfs: {} }, packs: {} }
  for (const tf of tfs) {
    const pack = seedPackOf({ AAA: rowsThrough(tf, asof, 300, 3) }, { tf, build, asof })
    site.packs[`${build}/${tf}.ffs`] = pack
    site.manifest.tfs[tf] = { url: `${build}/${tf}.ffs`, bytes: pack.length, sha256: sha(pack) }
  }
  return site
}
function edgeOf(site) {
  const fetchFn = vi.fn(async (url) => {
    const u = String(url)
    if (u === MANIFEST) return new Response(JSON.stringify(site.manifest))
    const name = u.slice(BASE.length)
    return site.packs[name] ? new Response(site.packs[name]) : new Response('nope', { status: 404 })
  })
  /** The packs asked so far, in order, as '<tf>'. */
  fetchFn.packs = () => fetchFn.mock.calls.map((c) => String(c[0])).filter((u) => u !== MANIFEST).map((u) => u.slice(u.lastIndexOf('/') + 1, -4))
  fetchFn.manifests = () => fetchFn.mock.calls.filter((c) => String(c[0]) === MANIFEST).length
  return fetchFn
}
/** A leader whose jitter waits are captured (resolved by hand). */
function tab(disk, fetchFn, { clock, engineOpts = {}, tabId = 'A', locks = null, makeChannel = null, liveOpts = undefined } = {}) {
  const posted = []
  const waits = []
  const core = createWorkerCore({
    tabId, locks, makeChannel, makeIO: async () => memoryIO(disk), fetchFn,
    post: (m) => posted.push(m), now: () => clock.t, liveOpts, engineOpts: { now: () => clock.t, ...engineOpts },
    jitterMs: 600_000, random: () => 0.5,
    wait: (ms) => new Promise((resolve) => { waits.push({ ms, resolve }) }),
  })
  let n = 0
  const ask = async (msg) => {
    const id = `${tabId}${++n}`
    await core.onMessage({ ...msg, id })
    return posted.find((m) => m.id === id)?.res
  }
  return { core, ask, waits }
}
const CLOCK = () => ({ t: Date.UTC(2026, 10, 30, 14, 25) })
const B1 = '20261128T0131Z'

describe('the first seed of a timeframe on screen skips the jitter', () => {
  it('the timeframes that may: every file but D', () => {
    expect(FIRST_SEED_TFS).toEqual(FILE_TFS.filter((tf) => tf !== 'D'))
    expect(FIRST_SEED_TFS).not.toContain('D')
  })

  it('on screen and not held: its pack downloads with NO wait, before every other; the others wait the jitter', async () => {
    const edge = edgeOf(siteOf(B1, '2026-11-27'))
    const A = tab(new Map(), edge, { clock: CLOCK() })
    expect(await A.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['15'] })).toEqual({ status: 'started' })
    await settle()
    expect(edge.packs()).toEqual(['15'])                              // downloaded: nothing waited for
    const info = await A.ask({ op: 'info' })
    expect(Object.keys(info.tfs)).toEqual(['15'])
    expect(info.jitter).toEqual({ waiting: true, lastMs: 300_000, until: CLOCK().t + 300_000, kept: false })   // D and 5 are waiting their jitter
    expect(A.waits.map((w) => w.ms)).toEqual([300_000])
    A.waits[0].resolve()
    const out = await A.core.ingesting()
    expect(edge.packs()).toEqual(['15', 'D', '5'])                    // the rest in ingest order, 15 never again
    expect(out.map((r) => [r.tf, r.status])).toEqual([['15', 'ingested'], ['D', 'ingested'], ['5', 'ingested']])
  })

  it('several on screen: one at a time, in ingest order, all before the wait', async () => {
    const edge = edgeOf(siteOf(B1, '2026-11-27'))
    const A = tab(new Map(), edge, { clock: CLOCK() })
    await A.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['15', '5', '60', 'nope'] })   // 60: not in this manifest
    await settle()
    expect(edge.packs()).toEqual(['5', '15'])
    expect(A.waits).toHaveLength(1)
    A.waits[0].resolve()
    await A.core.ingesting()
    expect(edge.packs()).toEqual(['5', '15', 'D'])
  })

  // (2026-12-13, tfs.FIRST_SEED_D) it waited the jitter until a fresh-profile run showed D / W / M on the network for 9 min
  it('D on screen and held by none: first-seeded at once by its own rule (workerCore.firstSeedD.test.js), the rest waits', async () => {
    const edge = edgeOf(siteOf(B1, '2026-11-27'))
    const A = tab(new Map(), edge, { clock: CLOCK() })
    await A.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['D'] })
    await settle()
    expect(edge.packs()).toEqual(['D'])
    expect(A.waits).toHaveLength(1)
    A.waits[0].resolve()
    await A.core.ingesting()
    expect(edge.packs()).toEqual(['D', '5', '15'])
  })

  it('on screen but HELD, with a newer build published: it waits the jitter like any nightly build', async () => {
    const clock = CLOCK()
    const disk = new Map()
    const site = siteOf(B1, '2026-11-27', ['15'])
    site.manifest.splits = { session: '2026-11-30', symbols: {} }     // the held copy passes the split guard today (Monday 11-30)
    const edge = edgeOf(site)
    const A = tab(disk, edge, { clock })
    await A.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['15'] })
    await A.core.ingesting()
    expect(edge.packs()).toEqual(['15'])
    A.core.close()
    // a later page load: 15 is held, and the site now names a newer build of it
    const B2 = '20261201T0131Z'
    Object.assign(site, siteOf(B2, '2026-11-30', ['15']))
    const edge2 = edgeOf(site)
    const B = tab(disk, edge2, { clock })
    await B.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['15'] })
    await settle()
    expect(edge2.packs()).toEqual([])                                  // nothing before the wait
    expect(B.waits).toHaveLength(1)
    expect((await B.ask({ op: 'info' })).tfs['15'].build).toBe(B1)     // the held generation still serves
    B.waits[0].resolve()
    await B.core.ingesting()
    expect(edge2.packs()).toEqual(['15'])
    expect((await B.ask({ op: 'info' })).tfs['15'].build).toBe(B2)
  })

  // ⭐ THE SECOND EXCEPTION (2026-12-05): a returning browser holds the build before last night's. Production, a
  // returning profile: 125 of 125 first visits read the network (48 'split') while the successor waited its jitter.
  describe('a held copy that no longer serves does not wait the jitter', () => {
    /** A browser holding B1 (as of Thursday 11-26, split list for Friday 11-27), reopened on Monday 11-30 against a newer build. */
    async function returning(tfs, change = () => {}) {
      const clock = CLOCK()
      const disk = new Map()
      const site = siteOf(B1, '2026-11-26', tfs)
      site.manifest.splits = { session: '2026-11-27', symbols: {} }
      const A = tab(disk, edgeOf(site), { clock })
      await A.ask({ op: 'ingest', manifestUrl: MANIFEST })
      await settle()
      A.waits[0].resolve()
      await A.core.ingesting()
      A.core.close()
      const B2 = '20261130T0131Z'
      Object.assign(site, siteOf(B2, '2026-11-27', tfs))
      site.manifest.splits = { session: '2026-11-30', symbols: {} }
      change(site.manifest)
      const edge = edgeOf(site)
      return { edge, B: tab(disk, edge, { clock }), B2 }
    }
    const delta = (m, tf) => { m.tfs[tf].delta = { base: B1, url: `nope-${tf}.delta`, bytes: 10, sha256: '00' } }

    it('on screen: its new build downloads at once (no delta offered), the files off screen wait', async () => {
      const { edge, B, B2 } = await returning(['D', '5', '15'])
      await B.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['15'] })
      await settle()
      expect(edge.packs()).toEqual(['15'])
      expect((await B.ask({ op: 'info' })).tfs['15'].build).toBe(B2)
      expect(B.waits).toHaveLength(1)                                  // D and 5: no delta, not on screen (D off screen: no fourth exception)
      B.waits[0].resolve()
      await B.core.ingesting()
      expect(edge.packs()).toEqual(['15', 'D', '5'])
    })

    it('a delta from the build held: every such file at once, D too, on screen or not', async () => {
      const { edge, B } = await returning(['D', '5', '15'], (m) => { delta(m, 'D'); delta(m, '5') })
      await B.ask({ op: 'ingest', manifestUrl: MANIFEST })             // names nothing on screen
      await settle()
      expect(edge.packs().filter((x) => !x.startsWith('nope'))).toEqual(['D', '5'])
      expect(B.waits).toHaveLength(1)                                  // 15: no delta, not on screen
    })

    it('a delta from ANOTHER build is no delta: D on screen is taken WHOLE, last, after its short jitter (the fourth exception)', async () => {
      const { edge, B, B2 } = await returning(['D', '5'], (m) => { delta(m, 'D'); m.tfs.D.delta.base = '20261101T0131Z' })
      await B.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['D', '5'] })
      await settle()
      expect(edge.packs()).toEqual(['5'])
      expect(B.waits.map((w) => w.ms)).toEqual([30_000])               // the short jitter (EXPIRED_D_JITTER_MS x 0.5)
      B.waits[0].resolve()
      await settle()
      const asked = edge.mock.calls.map((c) => String(c[0])).filter((u) => u !== MANIFEST)
      expect(asked).toEqual([`${BASE}${B2}/5.ffs`, `${BASE}${B2}/D.ffs`])   // the full pack; never the other build's delta
      expect(B.waits).toHaveLength(1)                                  // (the short one only: nothing left due, no jitter)
    })
  })

  it("an ask that names nothing (the page's override '0', an older page): every download waits, as before", async () => {
    for (const extra of [{}, { inView: [] }, { inView: 'nope' }]) {
      const edge = edgeOf(siteOf(B1, '2026-11-27'))
      const A = tab(new Map(), edge, { clock: CLOCK() })
      await A.ask({ op: 'ingest', manifestUrl: MANIFEST, ...extra })
      await settle()
      expect(edge.packs()).toEqual([])
      expect(A.waits).toHaveLength(1)
      A.waits[0].resolve()
      await A.core.ingesting()
      expect(edge.packs()).toEqual(['D', '5', '15'])
    }
  })

  it("the minute feed starts on the first seed (the page's `live` report came while the ingest ran), not after the jitter", async () => {
    const clock = { t: Date.UTC(2026, 10, 27, 23, 0) }                 // 18:00 ET on the packs' as-of day: the seed serves
    const edge = edgeOf(siteOf(B1, '2026-11-27'))
    const made = []
    const load = vi.fn(async () => ({ createMinuteFrameConsumer: (opts) => { const c = { opts, start: vi.fn(), stop: vi.fn(), syncNow: vi.fn(async () => ({})), status: () => ({}) }; made.push(c); return c } }))
    const A = tab(new Map(), edge, { clock, liveOpts: { load } })
    const asked = A.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['5'] })
    const lived = A.ask({ op: 'live', visible: true })                 // the client's order: the ingest, then the report
    await asked
    expect(await lived).toEqual({ status: 'starting' })
    await settle()
    const info = await A.ask({ op: 'info' })
    expect(info.jitter.waiting).toBe(true)
    expect(Object.keys(info.tfs)).toEqual(['5'])
    expect(info.live).toMatchObject({ running: true })
    A.waits[0].resolve()
    await A.core.ingesting()
    A.core.close()
  })

  it('"no room" still blocks: the room check refuses the first seed, and a standing marker asks nothing at all', async () => {
    const clock = CLOCK()
    const disk = new Map()
    const edge = edgeOf(siteOf(B1, '2026-11-27'))
    const estimate = async () => ({ quota: 1000, usage: 999 })
    const A = tab(disk, edge, { clock, engineOpts: { estimate } })
    await A.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['15'] })
    await settle()
    A.waits[0]?.resolve()
    const out = await A.core.ingesting()
    expect(edge.packs()).toEqual([])                                   // not one pack byte
    expect(out.some((r) => r.status === 'no-room')).toBe(true)
    expect(edge.manifests()).toBe(1)
    // the marker stands: the next ask, naming the same timeframe, asks nothing, not even the manifest
    expect(await A.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['15'] })).toMatchObject({ status: 'no-room' })
    expect(edge.manifests()).toBe(1)
    expect(edge.packs()).toEqual([])
  })
})

describe('one ingest at a time, whoever names a timeframe', () => {
  it('a second ask while one waits its jitter starts NO second ingest; the timeframe it names is first-seeded by the one in flight', async () => {
    const edge = edgeOf(siteOf(B1, '2026-11-27'))
    const A = tab(new Map(), edge, { clock: CLOCK() })
    await A.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: [] })   // nothing on screen it may seed
    await settle()
    expect(edge.packs()).toEqual([])
    const run = A.core.ingesting()
    expect(await A.ask({ op: 'ingest', manifestUrl: MANIFEST })).toEqual({ status: 'running' })
    await settle()
    expect(edge.packs()).toEqual([])                                   // an ask that names nothing wakes nothing
    expect(await A.ask({ op: 'ingest', manifestUrl: MANIFEST, recheck: true, inView: ['5'] })).toEqual({ status: 'running' })
    await settle()
    expect(A.core.ingesting()).toBe(run)                               // the same ingest
    expect(edge.manifests()).toBe(1)
    expect(A.waits).toHaveLength(1)                                    // no second wait drawn
    expect(edge.packs()).toEqual(['5'])                                // seeded during the wait
    expect((await A.ask({ op: 'info' })).jitter.waiting).toBe(true)    // ...which goes on
    expect(await A.ask({ op: 'ingest', manifestUrl: MANIFEST, recheck: true, inView: ['5', 'D'] })).toEqual({ status: 'running' })
    await settle()
    expect(edge.packs()).toEqual(['5', 'D'])                           // 5 once per ingest; D, held by none, after it
    A.waits[0].resolve()
    await run
    expect(edge.packs()).toEqual(['5', 'D', '15'])
    expect(A.core.ingesting()).toBeNull()
  })

  it('with no ingest in flight, a re-check that names a timeframe within the re-check window fetches nothing', async () => {
    const clock = CLOCK()
    const edge = edgeOf(siteOf(B1, '2026-11-27', ['5']))
    const A = tab(new Map(), edge, { clock })
    await A.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['5'] })
    await A.core.ingesting()
    expect(A.waits).toEqual([])                                        // all that was due was the first seed: no wait
    expect(await A.ask({ op: 'ingest', manifestUrl: MANIFEST, recheck: true, inView: ['15'] })).toEqual({ status: 'fresh' })
    expect(edge.manifests()).toBe(1)
  })

  it('a FOLLOWER tab naming a timeframe: the leader, and only the leader, seeds it, in its one ingest', async () => {
    const env = { disk: new Map(), locks: fakeLocks(), bus: fakeBus() }
    const clock = CLOCK()
    const leaderEdge = edgeOf(siteOf(B1, '2026-11-27'))
    const followerFetch = vi.fn()
    const A = tab(env.disk, leaderEdge, { clock, tabId: 'A', locks: env.locks, makeChannel: env.bus })
    await settle()
    const B = tab(env.disk, followerFetch, { clock, tabId: 'B', locks: env.locks, makeChannel: env.bus })
    await settle()
    expect(A.core.isLeader()).toBe(true)
    expect(B.core.isLeader()).toBe(false)
    expect(await A.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: [] })).toEqual({ status: 'started' })
    await settle()
    const run = A.core.ingesting()
    expect(await B.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['15'] })).toEqual({ status: 'running' })
    await settle()
    expect(followerFetch).not.toHaveBeenCalled()
    expect(B.core.ingesting()).toBeNull()
    expect(A.core.ingesting()).toBe(run)
    expect(leaderEdge.manifests()).toBe(1)
    expect(leaderEdge.packs()).toEqual(['15'])
    A.waits[0].resolve()
    await run
    expect(leaderEdge.packs()).toEqual(['15', 'D', '5'])
    A.core.close(); B.core.close()
  })
})

function fakeLocks() {
  const queues = new Map()
  const held = new Set()
  function next(name) {
    const q = queues.get(name)
    if (!q?.length || held.has(name)) return
    const { cb, resolve, reject } = q.shift()
    held.add(name)
    Promise.resolve().then(() => cb({ name })).then(
      (v) => { held.delete(name); resolve(v); next(name) },
      (e) => { held.delete(name); reject(e); next(name) },
    )
  }
  return {
    request(name, opts, cb) {
      if (typeof opts === 'function') { cb = opts; opts = {} }
      return new Promise((resolve, reject) => {
        if (!queues.has(name)) queues.set(name, [])
        if (opts.ifAvailable && (held.has(name) || queues.get(name).length)) {
          Promise.resolve().then(() => cb(null)).then(resolve, reject)
          return
        }
        queues.get(name).push({ cb, resolve, reject })
        next(name)
      })
    },
  }
}
function fakeBus() {
  const members = new Set()
  return () => {
    const ch = {
      onmessage: null,
      postMessage(data) {
        const copy = structuredClone(data)
        for (const m of members) if (m !== ch) queueMicrotask(() => m.onmessage?.({ data: structuredClone(copy) }))
      },
      close() { members.delete(ch) },
    }
    members.add(ch)
    return ch
  }
}
