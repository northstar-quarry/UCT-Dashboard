// @vitest-environment node
// THE EXT PACKS ON THE DEVICE (2026-12-05; tfs.js EXT_TFS, engine.js). The build publishes, per stored timeframe, a
// second pack holding the symbols the device packs leave out (the manifest's `ext[tf]`). The device downloads it after
// that timeframe's main pack and reads a symbol the main pack lacks from it. Main first, always: no ext entry, a
// failed ext download or the per-browser switch leaves the main pack exactly as it was.
import { describe, it, expect, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { createWorkerCore } from './workerCore'
import { memoryIO } from './io'
import { seedPackOf, synthBars } from './testing/fixtures'

const sha = (b) => createHash('sha256').update(b).digest('hex')
const BASE = 'https://x.test/seed/'
const MANIFEST = `${BASE}latest.json`
const settle = async (n = 60) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)) }
const STEP = { '5': 300, '15': 900, D: 86400 }
const rowsThrough = (tf, day, n, seed) => {
  const [y, m, d] = day.split('-').map(Number)
  const last = tf === 'D' ? Date.UTC(y, m - 1, d) / 1000 : Date.UTC(y, m - 1, d, 21, 0) / 1000 - STEP[tf]
  return synthBars(n, { step: STEP[tf], seed, t0: last - (n - 1) * STEP[tf] })
}
/** A site whose main packs hold AAA and whose ext packs (for `extTfs`) hold SMALL. */
function siteOf(build, asof, { tfs = ['5', '15'], extTfs = ['5', '15'], brokenExt = [] } = {}) {
  const site = { manifest: { v: 1, kind: 'ffseed', build, tfs: {} }, packs: {} }
  for (const tf of tfs) {
    const pack = seedPackOf({ AAA: rowsThrough(tf, asof, 300, 3) }, { tf, build, asof })
    site.packs[`${build}/${tf}.ffs`] = pack
    site.manifest.tfs[tf] = { url: `${build}/${tf}.ffs`, bytes: pack.length, sha256: sha(pack) }
  }
  for (const tf of extTfs) {
    const pack = seedPackOf({ SMALL: rowsThrough(tf, asof, 300, 7) }, { tf, build, asof })
    if (!brokenExt.includes(tf)) site.packs[`${build}/ext/${tf}.ffs`] = pack
    site.manifest.ext = { ...(site.manifest.ext || {}), [tf]: { url: `${build}/ext/${tf}.ffs`, bytes: pack.length, sha256: sha(pack) } }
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
  /** The packs asked so far, in order: '<tf>' or 'ext/<tf>'. */
  fetchFn.packs = () => fetchFn.mock.calls.map((c) => String(c[0])).filter((u) => u !== MANIFEST)
    .map((u) => u.slice(BASE.length).split('/').slice(1).join('/').slice(0, -4))
  return fetchFn
}
function tab(disk, fetchFn, clock) {
  const posted = []
  const waits = []
  const core = createWorkerCore({
    tabId: 'A', makeIO: async () => memoryIO(disk), fetchFn,
    post: (m) => posted.push(m), now: () => clock.t, engineOpts: { now: () => clock.t },
    jitterMs: 600_000, random: () => 0.5,
    wait: (ms) => new Promise((resolve) => { waits.push({ ms, resolve }) }),
  })
  let n = 0
  const ask = async (msg) => {
    const id = `A${++n}`
    await core.onMessage({ ...msg, id })
    return posted.find((m) => m.id === id)?.res
  }
  /** Run one whole ingest (the jitter wait released). */
  const ingest = async (extra = {}) => {
    await ask({ op: 'ingest', manifestUrl: MANIFEST, ...extra })
    await settle()
    for (const w of waits.splice(0)) w.resolve()
    return core.ingesting()
  }
  return { core, ask, waits, ingest }
}
// 21:00 ET on the as-of Friday: the seed alone is complete through its as-of day (no overlay, no split list needed)
const CLOCK = () => ({ t: Date.UTC(2026, 10, 28, 2, 0) })
const B1 = '20261128T0131Z'

describe('the ext packs on the device', () => {
  it('a symbol only the ext pack holds is served from it; a main symbol from the main pack', async () => {
    const edge = edgeOf(siteOf(B1, '2026-11-27'))
    const A = tab(new Map(), edge, CLOCK())
    await A.ingest()
    const info = await A.ask({ op: 'info' })
    expect(Object.keys(info.tfs).sort()).toEqual(['15', '5'])
    expect(Object.keys(info.ext).sort()).toEqual(['15', '5'])
    const small = await A.ask({ op: 'read', sym: 'SMALL', tf: '5' })
    expect(small?.ext).toBe(true)
    expect(small.build).toBe(B1)
    const aaa = await A.ask({ op: 'read', sym: 'AAA', tf: '5' })
    expect(aaa).toBeTruthy()
    expect(aaa.ext).toBeUndefined()
    expect(await A.ask({ op: 'why', sym: 'SMALL', tf: '5' })).toMatch(/^ext:/)
    expect(await A.ask({ op: 'why', sym: 'NOPE', tf: '5' })).toBe('missing')
  })

  it('every main pack downloads before any ext pack', async () => {
    const edge = edgeOf(siteOf(B1, '2026-11-27'))
    const A = tab(new Map(), edge, CLOCK())
    await A.ingest()
    expect(edge.packs()).toEqual(['5', '15', 'ext/5', 'ext/15'])
  })

  it('a manifest with no ext: nothing more is asked, and the symbol reads no-ext-file', async () => {
    const edge = edgeOf(siteOf(B1, '2026-11-27', { extTfs: [] }))
    const A = tab(new Map(), edge, CLOCK())
    await A.ingest()
    expect(edge.packs()).toEqual(['5', '15'])
    expect(await A.ask({ op: 'read', sym: 'AAA', tf: '5' })).toBeTruthy()
    expect(await A.ask({ op: 'read', sym: 'SMALL', tf: '5' })).toBeNull()
    expect(await A.ask({ op: 'why', sym: 'SMALL', tf: '5' })).toBe('no-ext-file')
  })

  it('an ext pack that fails to download changes nothing for the main pack, nor for the other ext pack', async () => {
    const edge = edgeOf(siteOf(B1, '2026-11-27', { brokenExt: ['5'] }))
    const A = tab(new Map(), edge, CLOCK())
    const out = await A.ingest()
    expect(out.filter((r) => !r.ext).map((r) => [r.tf, r.status])).toEqual([['5', 'ingested'], ['15', 'ingested']])
    expect(await A.ask({ op: 'read', sym: 'AAA', tf: '5' })).toBeTruthy()
    expect(await A.ask({ op: 'read', sym: 'SMALL', tf: '5' })).toBeNull()
    expect(await A.ask({ op: 'why', sym: 'SMALL', tf: '5' })).toBe('no-ext-file')
    expect((await A.ask({ op: 'read', sym: 'SMALL', tf: '15' }))?.ext).toBe(true)
  })

  it('the page switched ext off: no ext pack is asked and none is read', async () => {
    const edge = edgeOf(siteOf(B1, '2026-11-27'))
    const A = tab(new Map(), edge, CLOCK())
    await A.ingest({ ext: false })
    expect(edge.packs()).toEqual(['5', '15'])
    expect(await A.ask({ op: 'read', sym: 'SMALL', tf: '5', ext: false })).toBeNull()
    expect(await A.ask({ op: 'read', sym: 'AAA', tf: '5', ext: false })).toBeTruthy()
  })

  it('a held ext pack is not read by a page that switched ext off', async () => {
    const edge = edgeOf(siteOf(B1, '2026-11-27'))
    const A = tab(new Map(), edge, CLOCK())
    await A.ingest()
    expect((await A.ask({ op: 'read', sym: 'SMALL', tf: '5' }))?.ext).toBe(true)
    expect(await A.ask({ op: 'read', sym: 'SMALL', tf: '5', ext: false })).toBeNull()
  })

  it('first seed: a timeframe on screen gets its main pack, then its ext pack, with no wait; the rest wait', async () => {
    const edge = edgeOf(siteOf(B1, '2026-11-27'))
    const A = tab(new Map(), edge, CLOCK())
    await A.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['15'] })
    await settle()
    expect(edge.packs()).toEqual(['15', 'ext/15'])
    expect(A.waits).toHaveLength(1)
    for (const w of A.waits.splice(0)) w.resolve()
    await A.core.ingesting()
    expect(edge.packs()).toEqual(['15', 'ext/15', '5', 'ext/5'])
  })

  it('the next build: both packs move to it', async () => {
    const disk = new Map()
    const clock = CLOCK()
    const A = tab(disk, edgeOf(siteOf(B1, '2026-11-27')), clock)
    await A.ingest()
    const B2 = '20261205T0131Z'
    clock.t = Date.UTC(2026, 11, 5, 2, 0)   // 21:00 ET on the next build's as-of Friday
    const B = tab(disk, edgeOf(siteOf(B2, '2026-12-04')), clock)
    await B.ingest()
    const info = await B.ask({ op: 'info' })
    expect(info.tfs['5'].build).toBe(B2)
    expect(info.ext['5'].build).toBe(B2)
    expect((await B.ask({ op: 'read', sym: 'SMALL', tf: '5' }))?.build).toBe(B2)
  })
  it('main packs already held at the build (an earlier page, before the ext packs existed): the next page downloads the ext packs', async () => {
    const site = siteOf(B1, '2026-11-27')
    const disk = new Map()
    const edge = edgeOf(site)
    const A = tab(disk, edge, CLOCK())
    await A.ingest({ ext: false })
    expect(edge.packs()).toEqual(['5', '15'])
    A.core.close?.()
    const edge2 = edgeOf(site)
    const B = tab(disk, edge2, CLOCK())
    await B.ingest()
    await settle()
    expect(edge2.packs()).toEqual(['ext/5', 'ext/15'])
    expect(Object.keys((await B.ask({ op: 'info' })).ext).sort()).toEqual(['15', '5'])
  })
  it('main packs held at the build, no ext pack: a page naming the timeframe on screen gets its ext pack with no wait', async () => {
    const site = siteOf(B1, '2026-11-27')
    const disk = new Map()
    const A = tab(disk, edgeOf(site), CLOCK())
    await A.ingest({ ext: false })
    A.core.close?.()
    const edge2 = edgeOf(site)
    const B = tab(disk, edge2, CLOCK())
    await B.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['5'] })
    await settle(200)
    expect(edge2.packs()).toEqual(['ext/5'])
  })
})
