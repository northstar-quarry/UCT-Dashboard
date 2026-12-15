// @vitest-environment node
// ⭐ A W / M PACK BESIDE ANOTHER BUILD'S D IS A COPY THAT NO LONGER SERVES (2026-12-15; workerCore THE THIRD EXCEPTION).
// A W / M exceptions pack answers only beside a D copy of its own build (resample.composeServed `wm-other-build`). The
// ticker sweep of 2026-12-15 16:32Z opened on a profile holding D of build 20261215T0754Z (taken at 08:48Z from the pre-open
// republish's manifest, which named no W / M yet) and W / M of 20261215T0238Z. The manifest by then named 0754Z's W / M,
// but they waited out the download jitter (DOWNLOAD_JITTER_MS) and committed at 16:36:24Z: 14 W / M switches went to the
// server meanwhile, every one `wm-other-build`, none after.
//   O1 D held at the manifest's build, W / M of the build before: the W / M on screen downloads before the jitter wait
//      (the one not on screen waits it, as any held copy's successor without a delta)
//   O2 CONTROL: D itself of an older build than the manifest's: the W / M on screen waits the jitter as before (the new
//      W / M would answer only once that D lands)
import { describe, it, expect, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { createWorkerCore } from './workerCore'
import { memoryIO } from './io'
import { seedPackOf, synthBars } from './testing/fixtures'

const sha = (b) => createHash('sha256').update(b).digest('hex')
const BASE = 'https://x.test/seed/'
const MANIFEST = `${BASE}latest.json`
const settle = async (n = 60) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)) }
const CLOCK = () => ({ t: Date.UTC(2026, 10, 30, 14, 25) })      // Mon 09:25 ET: Friday's packs still serve
const ASOF = '2026-11-27'
const X = '20261128T0238Z'
const Y = '20261128T0754Z'

const FRI = Date.UTC(2026, 10, 27) / 1000
const rowsOf = (tf, seed) => {
  if (tf === 'D') return synthBars(300, { step: 86400, seed, t0: FRI - 299 * 86400 })
  if (tf === 'W') return synthBars(3, { step: 7 * 86400, seed, t0: FRI - 2 * 7 * 86400 })
  return synthBars(1, { step: 86400, seed, t0: Date.UTC(2026, 9, 1) / 1000 })
}
/** The site's packs of `build` (AAA), its manifest naming `tfs`. */
function siteOf(build, tfs, site = { manifest: null, packs: {} }) {
  // (the split list covers Monday: Friday's packs still serve, engine `expired` is false for every held file, so no
  // download below skips the jitter under the second exception)
  site.manifest = { v: 1, kind: 'ffseed', build, tfs: {}, splits: { session: '2026-11-30', symbols: {} } }
  for (const tf of tfs) {
    const pack = seedPackOf({ AAA: rowsOf(tf, build === X ? 3 : 4) }, { tf, build, asof: ASOF })
    site.packs[`${build}/${tf}.ffs`] = pack
    site.manifest.tfs[tf] = { url: `${build}/${tf}.ffs`, bytes: pack.length, sha256: sha(pack) }
  }
  return site
}
function edgeOf(site) {
  const fetchFn = vi.fn(async (url) => {
    const u = String(url)
    if (u === MANIFEST) return new Response(JSON.stringify(site.manifest))
    const whole = site.packs[u.slice(BASE.length)]
    return whole ? new Response(whole) : new Response('nope', { status: 404 })
  })
  /** The packs asked so far, in order, as '<tf>@<build>'. */
  fetchFn.packs = () => fetchFn.mock.calls.filter((c) => String(c[0]) !== MANIFEST).map((c) => {
    const [b, f] = String(c[0]).slice(BASE.length).split('/')
    return `${f.replace(/\.ffs$/, '')}@${b === X ? 'X' : 'Y'}`
  })
  return fetchFn
}
/** A leader whose jitter waits are captured (resolved by hand). */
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
  return { core, ask, waits }
}
/** A page load that takes the whole manifest (its jitter resolved), then closes. */
async function load(disk, site, clock) {
  const A = tab(disk, edgeOf(site), clock)
  await A.ask({ op: 'ingest', manifestUrl: MANIFEST })
  await settle()
  for (const w of A.waits) w.resolve()
  await A.core.ingesting()
  const info = await A.ask({ op: 'info' })
  info.expired = ['D', 'W', 'M'].map((tf) => A.core.engine().expired(tf))
  A.core.close()
  return info
}
const builds = (info) => Object.fromEntries(Object.entries(info.tfs).map(([tf, e]) => [tf, e.build === X ? 'X' : 'Y']))

describe('O1 D at the manifest build, W / M of the build before: the W / M on screen goes at once', () => {
  it('the pre-open republish: D of Y taken from a manifest that named no W / M, then Y names its W / M', async () => {
    const clock = CLOCK()
    const disk = new Map()
    const site = siteOf(X, ['D', 'W', 'M'])
    expect(builds(await load(disk, site, clock))).toEqual({ D: 'X', W: 'X', M: 'X' })
    siteOf(Y, ['D'], site)                                           // the republish: D, no W / M yet
    const held = await load(disk, site, clock)
    expect(builds(held)).toEqual({ D: 'Y', W: 'X', M: 'X' })
    expect(held.expired).toEqual([false, false, false])              // NON-VACUITY: no second exception applies
    siteOf(Y, ['D', 'W', 'M'], site)                                 // ...its W / M published beside it
    const edge = edgeOf(site)
    const B = tab(disk, edge, clock)
    await B.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['W'] })
    await settle()
    expect(edge.packs()).toEqual(['W@Y'])                            // before the wait
    expect(B.waits).toHaveLength(1)
    expect(builds(await B.ask({ op: 'info' }))).toEqual({ D: 'Y', W: 'Y', M: 'X' })
    B.waits[0].resolve()                                             // M was not on screen: it waited the jitter
    await B.core.ingesting()
    expect(edge.packs()).toEqual(['W@Y', 'M@Y'])
    expect(builds(await B.ask({ op: 'info' }))).toEqual({ D: 'Y', W: 'Y', M: 'Y' })
    B.core.close()
  })
})

describe('O2 CONTROL: a D of an older build than the manifest: the W / M on screen waits the jitter, as before', () => {
  it('nightly: X held whole, Y names D, W, M; W on screen is not downloaded before the wait', async () => {
    const clock = CLOCK()
    const disk = new Map()
    const site = siteOf(X, ['D', 'W', 'M'])
    await load(disk, site, clock)
    siteOf(Y, ['D', 'W', 'M'], site)
    const edge = edgeOf(site)
    const B = tab(disk, edge, clock)
    await B.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['W'] })
    await settle()
    expect(edge.packs()).toEqual([])
    expect(B.waits).toHaveLength(1)
    B.waits[0].resolve()
    await B.core.ingesting()
    expect(edge.packs()).toEqual(['D@Y', 'W@Y', 'M@Y'])
    B.core.close()
  })
})
