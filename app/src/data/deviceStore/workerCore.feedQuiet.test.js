// @vitest-environment node
// THE FEED A FIRST SEED STARTS WAITS FOR A QUIET PAGE (2026-12-05, workerCore FEED_QUIET_MS). Starting it the moment the
// first seed landed replayed the whole day under the member's switches (cloud rig: 0 flips of 14, paints 0.5-2 s late).
import { describe, it, expect, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { createWorkerCore } from './workerCore'
import { memoryIO } from './io'
import { seedPackOf, synthBars } from './testing/fixtures'

const sha = (b) => createHash('sha256').update(b).digest('hex')
const BASE = 'https://x.test/seed/'
const MANIFEST = `${BASE}latest.json`
const settle = async (n = 60) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)) }
const B1 = '20261128T0131Z'

function rig() {
  const rows = synthBars(300, { step: 900, seed: 3, t0: Date.UTC(2026, 10, 27, 21, 0) / 1000 - 900 - 299 * 900 })
  const pack = seedPackOf({ AAA: rows }, { tf: '15', build: B1, asof: '2026-11-27' })
  const manifest = { v: 1, kind: 'ffseed', build: B1, tfs: { '15': { url: `${B1}/15.ffs`, bytes: pack.length, sha256: sha(pack) } } }
  const feedCalls = []
  const fetchFn = vi.fn(async (url) => {
    const u = String(url)
    if (u === MANIFEST) return new Response(JSON.stringify(manifest))
    if (u.endsWith('.ffs')) return new Response(pack)
    return new Response('nope', { status: 404 })
  })
  const posted = []
  const clock = { t: Date.UTC(2026, 10, 28, 2, 0) }
  const quiet = { t: 1000, waits: [] }
  const core = createWorkerCore({
    tabId: 'A', makeIO: async () => memoryIO(new Map()), fetchFn, post: (m) => posted.push(m), now: () => clock.t,
    engineOpts: { now: () => clock.t }, liveOpts: { load: () => { feedCalls.push('load'); return new Promise(() => {}) } }, jitterMs: 600_000, random: () => 0.5, wait: () => new Promise(() => {}),
    quietClock: () => quiet.t, quietWait: (ms) => new Promise((resolve) => { quiet.waits.push({ ms, resolve }) }),
  })
  let n = 0
  const ask = async (msg) => { const id = `A${++n}`; await core.onMessage({ ...msg, id }); return posted.find((m) => m.id === id)?.res }
  const info = async () => (await ask({ op: 'info' }))
  return { core, ask, info, quiet, feedCalls }
}
// (a started feed loads its consumer: seen at `load`, never by asking 'live', which may itself start it)
const running = async (r) => { await settle(); return r.feedCalls.length > 0 }

describe('the feed a first seed starts waits for a quiet page', () => {
  it('no chart read asked: it starts at once', async () => {
    const r = rig()
    await r.ask({ op: 'live', visible: true })                      // the feed exists, no seed yet
    await r.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['15'] })
    await settle()
    expect(r.quiet.waits).toHaveLength(0)
    expect(await running(r)).toBe(true)
  })

  it('a chart read just asked: not started; started once no read has been asked for FEED_QUIET_MS', async () => {
    const r = rig()
    await r.ask({ op: 'live', visible: true })
    await r.ask({ op: 'read', sym: 'AAA', tf: '15' })               // the member is switching
    await r.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['15'] })
    await settle()
    expect(r.quiet.waits.length).toBeGreaterThan(0)                  // waiting for quiet
    expect(await running(r)).toBe(false)
    expect((await r.info()).tfs['15']).toBeTruthy()                  // the seed itself is held and read
    // another switch 2 s later: still not quiet
    r.quiet.t += 2000
    await r.ask({ op: 'read', sym: 'AAA', tf: '15' })
    r.quiet.waits.shift().resolve(); await settle()
    expect(r.quiet.waits.length).toBeGreaterThan(0)
    // 2.5 s with no read: it starts
    r.quiet.t += 2500
    r.quiet.waits.shift().resolve(); await settle()
    expect(r.quiet.waits).toHaveLength(0)
    expect(await running(r)).toBe(true)
  })

  it('never more than FEED_QUIET_MAX_MS: a member who never stops switching still gets today', async () => {
    const r = rig()
    await r.ask({ op: 'live', visible: true })
    await r.ask({ op: 'read', sym: 'AAA', tf: '15' })
    await r.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['15'] })
    await settle()
    r.quiet.t += 90_000
    await r.ask({ op: 'read', sym: 'AAA', tf: '15' })               // still switching
    expect(await running(r)).toBe(false)
    r.quiet.waits.shift().resolve(); await settle()
    expect(await running(r)).toBe(true)
  })

  it('a page report (live) while the member switches does not start it either', async () => {
    const r = rig()
    await r.ask({ op: 'live', visible: true })
    await r.ask({ op: 'read', sym: 'AAA', tf: '15' })
    await r.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['15'] })
    await settle()
    await r.ask({ op: 'live', visible: true })                      // the page's visible beat
    expect(await running(r)).toBe(false)
    r.quiet.t += 2500
    r.quiet.waits.shift().resolve(); await settle()
    expect(await running(r)).toBe(true)
  })
})
