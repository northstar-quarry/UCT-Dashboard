// @vitest-environment node
// ⭐ (2026-12-26) A PACK ON SCREEN THAT DOES NOT ARRIVE (rig c-d5t, PR #6536): the leader's half.
//   (a) THE JITTER IS KEPT PER BUILD (jitterKeep.js): a reload waits only for what is left of the moment drawn, never a new
//       0..10 min draw; a passed moment waits nothing; the next build draws again; a kept moment no draw could give (a
//       clock set back) is drawn again.
//   (b) A FIRST SEED THAT FAILED is asked once more in the same ingest (FIRST_SEED_RETRY_MS), before the jitter, and only once.
//   (c) A MANIFEST REQUEST THAT HANGS ends the ingest (MANIFEST_TIMEOUT_MS): the leader's one ingest is free for the next ask.
import { describe, it, expect, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { createWorkerCore, FIRST_SEED_RETRY_MS, MANIFEST_TIMEOUT_MS } from './workerCore'
import { JITTER_FILE } from './jitterKeep'
import { memoryIO } from './io'
import { seedPackOf, synthBars } from './testing/fixtures'

const sha = (b) => createHash('sha256').update(b).digest('hex')
const MANIFEST = 'https://x.test/seed/latest.json'
const settle = async (n = 30) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)) }
const JITTER = 600_000

const fiveMinThrough = (day, n, seed) => {
  const [y, m, d] = day.split('-').map(Number)
  const last = Date.UTC(y, m - 1, d, 20, 55) / 1000
  return synthBars(n, { step: 300, seed, t0: last - (n - 1) * 300 })
}
const packFor = (asof, build) => seedPackOf({ AAA: fiveMinThrough(asof, 400, 3) }, { tf: '5', build, asof })
const manifestOf = (build, pack) => ({ v: 1, kind: 'ffseed', build, tfs: { '5': { url: `${build}/5.ffs`, bytes: pack.length, sha256: sha(pack) } } })

/** `site.fail`: how many pack requests answer 503 first; `site.hangManifest`: the manifest's next N asks never answer. */
function edgeOf(site) {
  const fetchFn = vi.fn(async (url) => {
    const u = String(url)
    if (u === MANIFEST) {
      if (site.hangManifest > 0) { site.hangManifest--; return new Promise(() => {}) }
      return new Response(JSON.stringify(site.manifest))
    }
    if (site.fail > 0) { site.fail--; return new Response('busy', { status: 503 }) }
    const name = u.slice('https://x.test/seed/'.length)
    return site.packs[name] ? new Response(site.packs[name]) : new Response('nope', { status: 404 })
  })
  fetchFn.packs = () => fetchFn.mock.calls.filter((c) => String(c[0]) !== MANIFEST).length
  return fetchFn
}

/** A leader whose waits are captured (resolved by hand), its random draw `r`. */
function tab(disk, fetchFn, { r = 0.5, clock, ...o } = {}) {
  const posted = []
  const waits = []
  const core = createWorkerCore({
    tabId: 'A', locks: null, makeChannel: null, makeIO: async () => memoryIO(disk), fetchFn,
    post: (m) => posted.push(m), now: () => clock.t, engineOpts: { now: () => clock.t },
    jitterMs: JITTER, random: () => r,
    wait: (ms) => new Promise((resolve) => { waits.push({ ms, resolve }) }),
    ...o,
  })
  const ask = async (msg) => {
    const id = Math.random()
    await core.onMessage({ ...msg, id })
    return posted.find((m) => m.id === id)?.res
  }
  return { core, ask, waits }
}
const B1 = '20261128T0131Z'
const B2 = '20261201T0131Z'

describe('(a) the download jitter is kept per build across page loads (jitterKeep.js)', () => {
  it('a reload during the wait waits only for what is LEFT of the moment drawn, not a new draw', async () => {
    const clock = { t: Date.UTC(2026, 10, 30, 14, 25) }
    const p1 = packFor('2026-11-27', B1)
    const disk = new Map()
    const edge = edgeOf({ manifest: manifestOf(B1, p1), packs: { [`${B1}/5.ffs`]: p1 } })
    const A = tab(disk, edge, { r: 0.5, clock })
    await A.ask({ op: 'ingest', manifestUrl: MANIFEST })
    await settle()
    expect(A.waits.map((w) => w.ms)).toEqual([300_000])
    expect(disk.has(JITTER_FILE)).toBe(true)
    A.core.close()                                                    // the page is gone, mid-wait
    clock.t += 120_000
    const B = tab(disk, edge, { r: 0.99, clock })                     // another draw would wait 594 s
    await B.ask({ op: 'ingest', manifestUrl: MANIFEST })
    await settle()
    expect(B.waits.map((w) => w.ms)).toEqual([180_000])               // the rest of the first one
    expect((await B.ask({ op: 'info' })).jitter).toMatchObject({ waiting: true, lastMs: 180_000, kept: true })
    expect(edge.packs()).toBe(0)
    B.waits[0].resolve()
    await B.core.ingesting()
    expect(edge.packs()).toBe(1)
  })

  it('a moment that has passed waits nothing on the next page load (a download cut short resumes at once)', async () => {
    const clock = { t: Date.UTC(2026, 10, 30, 14, 25) }
    const p1 = packFor('2026-11-27', B1)
    const disk = new Map()
    const edge = edgeOf({ manifest: manifestOf(B1, p1), packs: { [`${B1}/5.ffs`]: p1 } })
    const A = tab(disk, edge, { r: 0.1, clock })
    await A.ask({ op: 'ingest', manifestUrl: MANIFEST })
    await settle()
    A.core.close()
    clock.t += 3_600_000
    const B = tab(disk, edge, { r: 0.99, clock })
    await B.ask({ op: 'ingest', manifestUrl: MANIFEST })
    await settle()
    expect(B.waits.map((w) => w.ms)).toEqual([0])
  })

  it('the next build draws a new moment; a kept moment no draw could give (a clock set back) is drawn again', async () => {
    const clock = { t: Date.UTC(2026, 10, 30, 14, 25) }
    const p1 = packFor('2026-11-27', B1)
    const p2 = packFor('2026-11-30', B2)
    const site = { manifest: manifestOf(B1, p1), packs: { [`${B1}/5.ffs`]: p1, [`${B2}/5.ffs`]: p2 } }
    const disk = new Map()
    const A = tab(disk, edgeOf(site), { r: 0.5, clock })
    await A.ask({ op: 'ingest', manifestUrl: MANIFEST })
    await settle()
    A.core.close()
    site.manifest = manifestOf(B2, p2)
    const B = tab(disk, edgeOf(site), { r: 0.25, clock })
    await B.ask({ op: 'ingest', manifestUrl: MANIFEST })
    await settle()
    expect(B.waits.map((w) => w.ms)).toEqual([150_000])               // B2's own draw, not B1's 300 s
    B.core.close()
    clock.t -= 3_600_000                                              // the clock set back an hour
    const C = tab(disk, edgeOf(site), { r: 0.75, clock })
    await C.ask({ op: 'ingest', manifestUrl: MANIFEST })
    await settle()
    expect(C.waits.map((w) => w.ms)).toEqual([450_000])               // never an hour plus
  })
})

describe('(b) a first seed that failed is asked once more, before the jitter', () => {
  it('pins: 5 s apart; the manifest within 30 s', () => {
    expect(FIRST_SEED_RETRY_MS).toBe(5_000)
    expect(MANIFEST_TIMEOUT_MS).toBe(30_000)
  })

  it('the timeframe on screen answered 503 once: asked again after FIRST_SEED_RETRY_MS, held, and nothing waits the jitter', async () => {
    const clock = { t: Date.UTC(2026, 10, 30, 14, 25) }
    const p1 = packFor('2026-11-27', B1)
    const edge = edgeOf({ manifest: manifestOf(B1, p1), packs: { [`${B1}/5.ffs`]: p1 }, fail: 1 })
    const A = tab(new Map(), edge, { r: 0.5, clock })
    await A.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['5'] })
    await settle()
    expect(edge.packs()).toBe(1)
    expect(A.waits.map((w) => w.ms)).toEqual([FIRST_SEED_RETRY_MS])   // the retry's wait, not the 300 s jitter
    A.waits[0].resolve()
    await A.core.ingesting()
    expect(edge.packs()).toBe(2)
    expect(A.waits.length).toBe(1)
    expect((await A.ask({ op: 'info' })).tfs['5'].build).toBe(B1)
  })

  it('only once: failing again, it falls to the jitter as before', async () => {
    const clock = { t: Date.UTC(2026, 10, 30, 14, 25) }
    const p1 = packFor('2026-11-27', B1)
    const edge = edgeOf({ manifest: manifestOf(B1, p1), packs: { [`${B1}/5.ffs`]: p1 }, fail: 2 })
    const A = tab(new Map(), edge, { r: 0.5, clock })
    await A.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['5'] })
    await settle()
    A.waits[0].resolve()
    await settle()
    expect(edge.packs()).toBe(2)
    expect(A.waits.map((w) => w.ms)).toEqual([FIRST_SEED_RETRY_MS, 300_000])
    A.waits[1].resolve()
    await A.core.ingesting()
    expect(edge.packs()).toBe(3)                                      // the rest, after the jitter
    expect((await A.ask({ op: 'info' })).tfs['5'].build).toBe(B1)
  })
})

describe('(b) ...D\'s first seed too (tfs.FIRST_SEED_D)', () => {
  it('D on screen, none held, answered 503 once: asked again after FIRST_SEED_RETRY_MS and held before any jitter', async () => {
    const clock = { t: Date.UTC(2026, 10, 30, 14, 25) }
    const t0 = Date.UTC(2026, 10, 27) / 1000 - 299 * 86400
    const pd = seedPackOf({ AAA: synthBars(300, { step: 86400, seed: 3, t0 }) }, { tf: 'D', build: B1, asof: '2026-11-27' })
    const manifest = { v: 1, kind: 'ffseed', build: B1, tfs: { D: { url: `${B1}/D.ffs`, bytes: pd.length, sha256: sha(pd) } } }
    const edge = edgeOf({ manifest, packs: { [`${B1}/D.ffs`]: pd }, fail: 1 })
    const A = tab(new Map(), edge, { r: 0.5, clock })
    await A.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['D'] })
    await settle()
    expect(edge.packs()).toBe(1)
    expect(A.waits.map((w) => w.ms)).toEqual([FIRST_SEED_RETRY_MS])
    A.waits[0].resolve()
    await A.core.ingesting()
    expect(edge.packs()).toBe(2)
    expect(A.waits.length).toBe(1)
    expect((await A.ask({ op: 'info' })).tfs.D.build).toBe(B1)
  })
})

describe('(c) a manifest request that never answers', () => {
  it('ends the ingest with an error after manifestTimeoutMs; the next ask is served', async () => {
    const clock = { t: Date.UTC(2026, 10, 30, 14, 25) }
    const p1 = packFor('2026-11-27', B1)
    const edge = edgeOf({ manifest: manifestOf(B1, p1), packs: { [`${B1}/5.ffs`]: p1 }, hangManifest: 1 })
    const A = tab(new Map(), edge, { r: 0, clock, manifestTimeoutMs: 30 })
    await A.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['5'] })
    const out = await A.core.ingesting()
    expect(out).toEqual([{ status: 'error', error: 'manifest: no answer in 30 ms' }])
    expect(await A.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['5'] })).toEqual({ status: 'started' })
    await A.core.ingesting()
    expect((await A.ask({ op: 'info' })).tfs['5'].build).toBe(B1)
  })
})
