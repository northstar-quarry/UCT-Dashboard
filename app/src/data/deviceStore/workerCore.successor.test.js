// @vitest-environment node
// (2026-12-09) THE LEADER LOOKS FOR TONIGHT'S BUILD (successor.js). From 21:30 ET of a session until a build as of that
// session is held, the manifest is re-checked every SUCCESSOR_RECHECK_MS (3 min) instead of every 25, on any visible
// page's report (its 60 s beat, or becoming visible) without waiting for a page's 30-minute ask. Hidden pages ask
// nothing; a held build as of that session ends it.
import { describe, it, expect, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { createWorkerCore, MANIFEST_RECHECK_MIN_MS } from './workerCore'
import { SUCCESSOR_RECHECK_MS, SUCCESSOR_FROM_MINUTE, expectedAsof, successorDue } from './successor'
import { memoryIO } from './io'
import { seedPackOf, synthBars } from './testing/fixtures'

const sha = (b) => createHash('sha256').update(b).digest('hex')
const MIN = 60_000
const MANIFEST = 'https://x.test/seed/latest.json'
const settle = async (n = 20) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)) }
const ET = (y, mo, d, h, mi) => Date.UTC(y, mo - 1, d, h + 5, mi)          // EST wall clock -> UTC ms (November)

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
  return fetchFn
}

function fakeConsumers() {
  const load = vi.fn(async () => ({ createMinuteFrameConsumer: () => ({ start: vi.fn(), stop: vi.fn(), syncNow: vi.fn(async () => ({})), status: () => ({}) }) }))
  return { load }
}

function tab(fetchFn, clock) {
  const posted = []
  const { load } = fakeConsumers()
  const core = createWorkerCore({
    tabId: 'A', locks: null, makeChannel: null, makeIO: async () => memoryIO(new Map()), fetchFn,
    post: (m) => posted.push(m), now: () => clock.t, liveOpts: { load }, engineOpts: { now: () => clock.t },
  })
  const ask = async (msg) => {
    const id = Math.random()
    await core.onMessage({ ...msg, id })
    return posted.find((m) => m.id === id)?.res
  }
  return { core, ask }
}

describe('successor.js: which build is due', () => {
  it('the numbers: from 21:30 ET, every 3 minutes', () => {
    expect(SUCCESSOR_FROM_MINUTE).toBe(21 * 60 + 30)
    expect(SUCCESSOR_RECHECK_MS).toBe(3 * MIN)
    expect(SUCCESSOR_RECHECK_MS).toBeLessThan(MANIFEST_RECHECK_MIN_MS)
  })

  it('the session whose build may be out: its own from 21:30 ET, else the session before (weekends, holidays)', () => {
    expect(expectedAsof(ET(2026, 11, 19, 21, 29))).toBe('2026-11-18')     // Thu before 21:30: Wednesday's
    expect(expectedAsof(ET(2026, 11, 19, 21, 30))).toBe('2026-11-19')     // Thu 21:30: Thursday's
    expect(expectedAsof(ET(2026, 11, 20, 3, 0))).toBe('2026-11-19')       // Fri 03:00: still Thursday's
    expect(expectedAsof(ET(2026, 11, 22, 12, 0))).toBe('2026-11-20')      // Sunday: Friday's
    expect(expectedAsof(ET(2026, 11, 26, 22, 0))).toBe('2026-11-25')      // Thanksgiving night: Wednesday's
    expect(successorDue('2026-11-18', ET(2026, 11, 19, 21, 30))).toBe(true)
    expect(successorDue('2026-11-19', ET(2026, 11, 19, 21, 30))).toBe(false)
    expect(successorDue('2026-11-18', ET(2026, 11, 19, 21, 29))).toBe(false)
    expect(successorDue(null, ET(2026, 11, 19, 21, 30))).toBe(false)      // nothing held: the first seed's own path
  })
})

describe('the leader looks for the successor', () => {
  async function heldWednesday() {
    const clock = { t: ET(2026, 11, 18, 22, 0) }                          // Wed 22:00 ET: Wednesday's build lands
    const p1 = packFor('2026-11-18', '20261119T0300Z')
    const p2 = packFor('2026-11-19', '20261120T0300Z')
    const site = { manifest: manifestOf('20261119T0300Z', p1), packs: { '20261119T0300Z/5.ffs': p1, '20261120T0300Z/5.ffs': p2 } }
    const edge = edgeOf(site)
    const A = tab(edge, clock)
    await A.ask({ op: 'ingest', manifestUrl: MANIFEST })
    await A.core.ingesting()
    return { clock, site, edge, A, p2 }
  }

  it('a re-check before 21:30 keeps the 25-minute bound; from 21:30 it is 3 minutes', async () => {
    const { clock, edge, A } = await heldWednesday()
    clock.t = ET(2026, 11, 19, 21, 0)
    expect(await A.ask({ op: 'ingest', manifestUrl: MANIFEST, recheck: true })).toEqual({ status: 'started' })
    await A.core.ingesting()
    expect(edge.manifests()).toBe(2)
    clock.t = ET(2026, 11, 19, 21, 29)                                     // 29 min later: not yet due, bound 25 min
    expect(await A.ask({ op: 'ingest', manifestUrl: MANIFEST, recheck: true })).toEqual({ status: 'started' })
    await A.core.ingesting()
    clock.t = ET(2026, 11, 19, 21, 31)                                     // 2 min later, due: still under 3 min
    expect(await A.ask({ op: 'ingest', manifestUrl: MANIFEST, recheck: true })).toEqual({ status: 'fresh' })
    clock.t = ET(2026, 11, 19, 21, 32)                                     // 3 min: asked
    expect(await A.ask({ op: 'ingest', manifestUrl: MANIFEST, recheck: true })).toEqual({ status: 'started' })
    await A.core.ingesting()
    expect(edge.manifests()).toBe(4)
    A.core.close()
  })

  it("a visible page's report looks for it every 3 minutes, a hidden one never; the build found ends it", async () => {
    const { clock, site, edge, A, p2 } = await heldWednesday()
    clock.t = ET(2026, 11, 19, 20, 0)                                      // before 21:30: a report asks nothing
    await A.ask({ op: 'live', visible: true })
    await settle()
    expect(edge.manifests()).toBe(1)
    clock.t = ET(2026, 11, 19, 21, 30)
    await A.ask({ op: 'live', visible: false })                            // hidden: nothing
    await settle()
    expect(edge.manifests()).toBe(1)
    await A.ask({ op: 'live', visible: true })                             // visible (becoming visible, or its beat)
    await A.core.ingesting(); await settle()
    expect(edge.manifests()).toBe(2)
    clock.t += 2 * MIN
    await A.ask({ op: 'live', visible: true })
    await settle()
    expect(edge.manifests()).toBe(2)                                       // under 3 minutes
    site.manifest = manifestOf('20261120T0300Z', p2)                       // Thursday's build is published
    clock.t += MIN
    await A.ask({ op: 'live', visible: true })
    await A.core.ingesting(); await settle()
    expect(edge.manifests()).toBe(3)
    expect((await A.ask({ op: 'info' })).tfs['5'].build).toBe('20261120T0300Z')
    for (let i = 0; i < 5; i++) {                                          // held: not due any more
      clock.t += 5 * MIN
      await A.ask({ op: 'live', visible: true })
      await settle()
    }
    expect(edge.manifests()).toBe(3)
    A.core.close()
  })

  it('nothing is looked for before any page asked for the seed (no manifest URL known)', async () => {
    const clock = { t: ET(2026, 11, 19, 22, 0) }
    const edge = edgeOf({ manifest: null, packs: {} })
    const A = tab(edge, clock)
    await A.ask({ op: 'live', visible: true })
    await settle()
    expect(edge).not.toHaveBeenCalled()
    A.core.close()
  })
})
