// @vitest-environment node
// ⭐ A NEW DEVICE'S D, W AND M FROM THE DEVICE WITHIN THE FIRST MINUTES (2026-12-13; tfs.FIRST_SEED_D, workerCore THE FIRST
// SEED). A fresh signed-in profile on production (rig v3-20261213T0135Z-c, 15 min): every pack but D held by 78 s, D at
// 543 s (its jitter, then ~147 MB), and 30 of the 56 slow switches were D / W / M charts read from the network ('no-file'
// for D; 'no-daily' for W and M, whose packs were held but answer only beside the D copy of their build). The D pack had
// been left out of the first seed on the premise that the IndexedDB bars pack paints those charts meanwhile; it does not
// (its ~300 rows never cover a view, and the switch holds a saved copy for the deep history: useSymbolHandoff 'deep-device').
//   D1 a device that holds NO generation of D, with D named on screen: D downloads before the jitter wait, AFTER every
//      smaller first seed named with it, and without its ext pack (xD waits the jitter)
//   D2 an EXPIRED held D ON SCREEN (an older build, no delta from it) is the fourth exception (2026-12-19, DT1; workerCore
//      EXPIRED_D_JITTER_MS): after its own short jitter, AFTER every smaller seed due, yielding to one named meanwhile. Off
//      screen, or switched off by the page (expiredD: false), it waits the jitter as ruled 11-28 (the herd at the bell). A
//      held D that still serves waits. xD is never taken this way.
//   D3 a smaller first seed named while D's downloads: D yields (aborted, its bytes kept), the small one goes, and D
//      RESUMES from the bytes on disk (one Range ask, never a second download from zero)
//   D4 naming a timeframe already held never interrupts D
import { describe, it, expect, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { createWorkerCore } from './workerCore'
import { memoryIO } from './io'
import { FIRST_SEED_D, FIRST_SEED_TFS, IN_VIEW_TFS } from './tfs'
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
/** A site publishing main packs of `tfs` (AAA) and ext packs of `extTfs` (SMALL), one build. */
function siteOf(build, asof, tfs = ['D', '5', '15'], extTfs = []) {
  const site = { manifest: { v: 1, kind: 'ffseed', build, tfs: {} }, packs: {} }
  for (const tf of tfs) {
    // (D: deep enough that the download takes several chunks, so it can be interrupted)
    const pack = seedPackOf({ AAA: rowsThrough(tf, asof, tf === 'D' ? 3000 : 300, 3) }, { tf, build, asof })
    site.packs[`${build}/${tf}.ffs`] = pack
    site.manifest.tfs[tf] = { url: `${build}/${tf}.ffs`, bytes: pack.length, sha256: sha(pack) }
  }
  for (const tf of extTfs) {
    const pack = seedPackOf({ SMALL: rowsThrough(tf, asof, 300, 5) }, { tf, build, asof })
    site.packs[`${build}/ext/${tf}.ffs`] = pack
    site.manifest.ext = { ...(site.manifest.ext || {}), [tf]: { url: `${build}/ext/${tf}.ffs`, bytes: pack.length, sha256: sha(pack) } }
  }
  return site
}
const CHUNK = 4096
/** An edge whose pack bodies stream in CHUNK-byte pieces; Range asks are answered 206; `hold` stalls one pack's body
 *  after its first chunk until released (and an abort of that fetch errors the body, as a browser's does). */
function edgeOf(site, { hold = null } = {}) {
  const gates = []
  const fetchFn = vi.fn(async (url, opts = {}) => {
    const u = String(url)
    if (u === MANIFEST) return new Response(JSON.stringify(site.manifest))
    const name = u.slice(BASE.length)
    const whole = site.packs[name]
    if (!whole) return new Response('nope', { status: 404 })
    const m = /bytes=(\d+)-/.exec(opts.headers?.Range || '')
    const from = m ? Number(m[1]) : 0
    const bytes = whole.subarray(from)
    const stalls = hold != null && name.endsWith(`/${hold}.ffs`) && !name.includes('/ext/')
    let gate = null
    if (stalls) { gate = {}; gate.p = new Promise((r) => { gate.release = r }); gates.push(gate) }
    let at = 0
    let sent = 0
    const body = new ReadableStream({
      start(ctl) { opts.signal?.addEventListener?.('abort', () => { try { ctl.error(new DOMException('aborted', 'AbortError')) } catch { /* closed */ } }) },
      async pull(ctl) {
        if (gate && sent === 1) await gate.p
        if (opts.signal?.aborted) return
        if (at >= bytes.length) { ctl.close(); return }
        ctl.enqueue(bytes.slice(at, at + CHUNK))
        at += CHUNK
        sent++
      },
    })
    return m ? new Response(body, { status: 206, headers: { 'content-range': `bytes ${from}-${whole.length - 1}/${whole.length}` } }) : new Response(body)
  })
  /** The packs asked so far, in order: '<tf>' or 'ext/<tf>', with '@<from>' for a Range ask. */
  fetchFn.packs = () => fetchFn.mock.calls.filter((c) => String(c[0]) !== MANIFEST).map((c) => {
    const u = String(c[0]).slice(BASE.length).replace(/^[^/]+\//, '').replace(/\.ffs$/, '')
    const r = /bytes=(\d+)-/.exec(c[1]?.headers?.Range || '')
    return r ? `${u}@${r[1]}` : u
  })
  fetchFn.release = () => { for (const g of gates.splice(0)) g.release() }
  fetchFn.held = () => gates.length
  return fetchFn
}
/** A leader whose jitter waits are captured (resolved by hand). */
function tab(disk, fetchFn, { clock } = {}) {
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
  return { core, ask, waits }
}
const CLOCK = () => ({ t: Date.UTC(2026, 10, 30, 14, 25) })
const B1 = '20261128T0131Z'

describe('the lists', () => {
  it('a page names D on screen too; D is not one of the timeframes that skip the jitter when HELD', () => {
    expect(FIRST_SEED_D).toBe('D')
    expect(IN_VIEW_TFS).toEqual([...FIRST_SEED_TFS, 'D'])
    expect(FIRST_SEED_TFS).not.toContain('D')
  })
})

describe('D1 a device holding no D: D on screen downloads before the jitter, after the smaller first seeds', () => {
  it('D alone on screen: D at once; the rest waits the jitter', async () => {
    const edge = edgeOf(siteOf(B1, '2026-11-27'))
    const A = tab(new Map(), edge, { clock: CLOCK() })
    await A.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['D'] })
    await settle()
    expect(edge.packs()).toEqual(['D'])
    const info = await A.ask({ op: 'info' })
    expect(Object.keys(info.tfs)).toEqual(['D'])
    expect(info.jitter.waiting).toBe(true)
    A.waits[0].resolve()
    await A.core.ingesting()
    expect(edge.packs()).toEqual(['D', '5', '15'])                    // D never again
  })

  it('named with smaller ones: D AFTER them (the intraday first seeds never wait on the big file), all before the wait', async () => {
    const edge = edgeOf(siteOf(B1, '2026-11-27'))
    const A = tab(new Map(), edge, { clock: CLOCK() })
    await A.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['D', '15'] })
    await settle()
    expect(edge.packs()).toEqual(['15', 'D'])
    expect(A.waits).toHaveLength(1)
    A.waits[0].resolve()
    await A.core.ingesting()
    expect(edge.packs()).toEqual(['15', 'D', '5'])
  })

  it("without D's ext pack: xD waits the jitter (the smaller ext packs of the timeframes on screen do not)", async () => {
    const edge = edgeOf(siteOf(B1, '2026-11-27', ['D', '5', '15'], ['D', '15']))
    const A = tab(new Map(), edge, { clock: CLOCK() })
    await A.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['D', '15'] })
    await settle()
    expect(edge.packs()).toEqual(['15', 'ext/15', 'D'])
    A.waits[0].resolve()
    await A.core.ingesting()
    expect(edge.packs()).toEqual(['15', 'ext/15', 'D', '5', 'ext/D'])
  })

  it('named while the ingest waits out its jitter: the wait wakes for D', async () => {
    const edge = edgeOf(siteOf(B1, '2026-11-27'))
    const A = tab(new Map(), edge, { clock: CLOCK() })
    await A.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['5'] })
    await settle()
    expect(edge.packs()).toEqual(['5'])
    expect(await A.ask({ op: 'ingest', manifestUrl: MANIFEST, recheck: true, inView: ['D'] })).toEqual({ status: 'running' })
    await settle()
    expect(edge.packs()).toEqual(['5', 'D'])
    expect((await A.ask({ op: 'info' })).jitter.waiting).toBe(true)  // ...which goes on, for 15
    A.waits[0].resolve()
    await A.core.ingesting()
    expect(edge.packs()).toEqual(['5', 'D', '15'])
  })
})

/** A device that took build B1 (asof, held sp session), then a newer build with no delta from it. */
async function returning({ asof, session, inView, hold = null, ext = [], extra = {} }) {
  const clock = CLOCK()
  const disk = new Map()
  const site = siteOf(B1, asof, ['D', '5'], ext)
  site.manifest.splits = { session, symbols: {} }
  const A = tab(disk, edgeOf(site), { clock })
  await A.ask({ op: 'ingest', manifestUrl: MANIFEST })
  await settle()
  A.waits[0].resolve()
  await A.core.ingesting()
  A.core.close()
  Object.assign(site, siteOf(B2, '2026-11-27', ['D', '5'], ext))
  site.manifest.splits = { session: '2026-11-30', symbols: {} }
  const edge = edgeOf(site, { hold })
  const B = tab(disk, edge, { clock })
  await B.ask({ op: 'ingest', manifestUrl: MANIFEST, ...(inView ? { inView } : {}), ...extra })
  await settle()
  return { B, edge }
}
const B2 = '20261130T0131Z'

describe('D2 an EXPIRED held D on screen: last, after a short jitter; otherwise the jitter as ruled', () => {
  it('expired, no delta, D and 5 on screen: 5 at once, D after its short jitter (30 s here), before the long one', async () => {
    const { B, edge } = await returning({ asof: '2026-11-26', session: '2026-11-27', inView: ['D', '5'] })
    expect(edge.packs()).toEqual(['5'])
    expect(B.waits.map((w) => w.ms)).toEqual([30_000])
    B.waits[0].resolve()
    await settle()
    expect(edge.packs()).toEqual(['5', 'D'])
    expect((await B.ask({ op: 'info' })).tfs.D.build).toBe(B2)
  })
  it('expired but NOT on screen: the long jitter, as ruled (the morning herd)', async () => {
    const { B, edge } = await returning({ asof: '2026-11-26', session: '2026-11-27', inView: null })
    expect(edge.packs()).toEqual([])
    expect(B.waits.map((w) => w.ms)).toEqual([300_000])
  })
  it("the page's switch off (expiredD: false): D on screen waits the long jitter", async () => {
    const { B, edge } = await returning({ asof: '2026-11-26', session: '2026-11-27', inView: ['D', '5'], extra: { expiredD: false } })
    expect(edge.packs()).toEqual(['5'])
    expect(B.waits.map((w) => w.ms)).toEqual([300_000])
  })
  it('a held D that still serves (its split list reaches today) waits the long jitter, on screen or not', async () => {
    const { B, edge } = await returning({ asof: '2026-11-27', session: '2026-11-30', inView: ['D'] })
    expect(edge.packs()).toEqual([])
    expect(B.waits.map((w) => w.ms)).toEqual([300_000])
    expect((await B.ask({ op: 'info' })).tfs.D.build).toBe(B1)
  })
  it('never xD: after D, the expired ext pack waits the long jitter', async () => {
    const { B, edge } = await returning({ asof: '2026-11-26', session: '2026-11-27', inView: ['D'], ext: ['D'] })
    B.waits[0].resolve()
    await settle()
    expect(edge.packs()).toEqual(['D'])
    expect(B.waits.map((w) => w.ms)).toEqual([30_000, 300_000])
  })
  it('a smaller seed named during the short jitter goes first; one named while D downloads makes it yield and resume', async () => {
    const { B, edge } = await returning({ asof: '2026-11-26', session: '2026-11-27', inView: ['D'], hold: 'D' })
    expect(edge.packs()).toEqual([])
    expect(await B.ask({ op: 'ingest', manifestUrl: MANIFEST, recheck: true, inView: ['5'] })).toEqual({ status: 'running' })
    await settle()
    expect(edge.packs()).toEqual(['5'])                               // 5 went in the short wait; D still waits it
    const short = B.waits.filter((w) => w.ms <= 30_000)
    short[short.length - 1].resolve()
    await settle()
    expect(edge.packs()).toEqual(['5', 'D'])
    edge.release()
    await settle()
    expect((await B.ask({ op: 'info' })).tfs.D.build).toBe(B2)
  })
})

describe("D3 a smaller first seed named while D's downloads goes first, and D resumes", () => {
  it('D yields: aborted with its bytes kept, 5 downloads, D resumes from those bytes (a Range ask) and is held', async () => {
    const site = siteOf(B1, '2026-11-27')
    const edge = edgeOf(site, { hold: 'D' })
    const A = tab(new Map(), edge, { clock: CLOCK() })
    await A.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['D'] })
    await settle()
    expect(edge.packs()).toEqual(['D'])
    expect(edge.held()).toBe(1)                                       // D's body is stalled after its first chunk
    expect(await A.ask({ op: 'ingest', manifestUrl: MANIFEST, recheck: true, inView: ['5'] })).toEqual({ status: 'running' })
    await settle()
    edge.release()
    await settle()
    expect(edge.packs()).toEqual(['D', '5', `D@${CHUNK}`])            // 5 between; D resumed from the first chunk
    const info = await A.ask({ op: 'info' })
    expect(Object.keys(info.tfs).sort()).toEqual(['5', 'D'])
    expect(info.tfs.D.build).toBe(B1)
    A.waits[0].resolve()
    const out = await A.core.ingesting()
    expect(edge.packs()).toEqual(['D', '5', `D@${CHUNK}`, '15'])
    expect(out.filter((r) => r.status === 'error')).toEqual([])      // the yield is no failure of the ingest
    expect(out.map((r) => [r.tf, r.status])).toEqual([['5', 'ingested'], ['D', 'ingested'], ['15', 'ingested']])
  })
})

describe('D4 a timeframe already held never interrupts D', () => {
  it("naming 5 again (held) or D again: D's download runs on, once", async () => {
    const edge = edgeOf(siteOf(B1, '2026-11-27'), { hold: 'D' })
    const A = tab(new Map(), edge, { clock: CLOCK() })
    await A.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['5', 'D'] })
    await settle()
    expect(edge.packs()).toEqual(['5', 'D'])
    await A.ask({ op: 'ingest', manifestUrl: MANIFEST, recheck: true, inView: ['5'] })
    await A.ask({ op: 'ingest', manifestUrl: MANIFEST, recheck: true, inView: ['D'] })
    await settle()
    edge.release()
    await settle()
    expect(edge.packs()).toEqual(['5', 'D'])
    expect(Object.keys((await A.ask({ op: 'info' })).tfs).sort()).toEqual(['5', 'D'])
  })
})
