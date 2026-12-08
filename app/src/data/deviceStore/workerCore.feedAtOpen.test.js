// @vitest-environment node
// ⭐ THE PAGE-OPEN FEED (2026-12-08, workerCore FEED_AT_OPEN). The feed's catch-up waited for the first chart paint, an
// idle period, the ingest in flight and FEED_QUIET_MS of no chart read: a member clicking from the moment the page opened
// held it off (production, market hours: the first ~33 s of switches refused not-fresh). A page's ask made AT OPEN starts
// a feed whose held seed serves at once, whatever the member is doing (O1); nothing else changes (O2: a hidden page, no
// seed). The member's URGENT read still goes first: the replay's yield waits while one is served, bounded (O3). The
// leader's timing of it all is one diagnostics read (O4).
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

function rig({ urgentYieldMaxMs } = {}) {
  const rows = synthBars(300, { step: 900, seed: 3, t0: Date.UTC(2026, 10, 27, 21, 0) / 1000 - 900 - 299 * 900 })
  const pack = seedPackOf({ AAA: rows }, { tf: '15', build: B1, asof: '2026-11-27' })
  const manifest = { v: 1, kind: 'ffseed', build: B1, tfs: { '15': { url: `${B1}/15.ffs`, bytes: pack.length, sha256: sha(pack) } } }
  const fetchFn = vi.fn(async (url) => {
    const u = String(url)
    if (u === MANIFEST) return new Response(JSON.stringify(manifest))
    if (u.endsWith('.ffs')) return new Response(pack)
    return new Response('nope', { status: 404 })
  })
  const posted = []
  const clock = { t: Date.UTC(2026, 10, 28, 2, 0) }
  const quiet = { t: 1000, waits: [] }
  const consumers = []
  // the feed's consumer, faked: seen when it is made and started; its options (the yield) kept
  const load = () => ({
    createMinuteFrameConsumer: (opts) => {
      const c = { opts, started: 0, start() { c.started++ }, stop() {}, syncNow: async () => {}, status: () => ({ catchUps: [] }) }
      consumers.push(c)
      return c
    },
  })
  const core = createWorkerCore({
    tabId: 'A', makeIO: async () => memoryIO(new Map()), fetchFn, post: (m) => posted.push(m), now: () => clock.t,
    engineOpts: { now: () => clock.t }, liveOpts: { load }, jitterMs: 0,
    quietClock: () => quiet.t, quietWait: (ms) => new Promise((resolve) => { quiet.waits.push({ ms, resolve }) }),
    ...(urgentYieldMaxMs != null ? { urgentYieldMaxMs } : {}),
  })
  let n = 0
  const ask = async (msg) => { const id = `A${++n}`; await core.onMessage({ ...msg, id }); return posted.find((m) => m.id === id)?.res }
  const post = (msg) => { const id = `A${++n}`; return core.onMessage({ ...msg, id }) }
  const seeded = async () => { await ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['15'] }); await core.ingesting(); await settle() }
  const running = async () => { await settle(); return consumers.some((c) => c.started > 0) }
  return { core, ask, post, seeded, running, quiet, consumers, clock }
}

describe('the page-open feed', () => {
  it('O1 a seed that serves: the at-open ask starts the feed NOW, while the member is switching (the gate alone waits)', async () => {
    const r = rig()
    await r.seeded()
    await r.ask({ op: 'read', sym: 'AAA', tf: '15', urgent: true })   // the member's first chart, just asked
    await r.ask({ op: 'live', visible: true, atOpen: true })
    expect(await r.running()).toBe(true)
    expect(r.quiet.waits).toHaveLength(0)                              // no quiet wait

    // the control: the same page without the at-open ask waits for a quiet page, as before
    const g = rig()
    await g.seeded()
    await g.ask({ op: 'read', sym: 'AAA', tf: '15', urgent: true })
    await g.ask({ op: 'live', visible: true })
    expect(await g.running()).toBe(false)
    expect(g.quiet.waits.length).toBeGreaterThan(0)
    r.core.close(); g.core.close()
  })

  it('O2 nothing else changes: a hidden page, or no seed held, does not start it at open', async () => {
    const h = rig()
    await h.seeded()
    await h.ask({ op: 'read', sym: 'AAA', tf: '15', urgent: true })
    await h.ask({ op: 'live', visible: false, atOpen: true })
    expect(await h.running()).toBe(false)                              // the gate's path: it waits for a quiet page
    expect(h.quiet.waits.length).toBeGreaterThan(0)

    const s = rig()
    const res = await s.ask({ op: 'live', visible: true, atOpen: true })   // no seed yet
    expect(await s.running()).toBe(false)
    expect(res.status).toBe('no-seed')
    h.core.close(); s.core.close()
  })

  it('O3 the replay never takes the thread while an URGENT read is served (bounded); a background read is not waited for', async () => {
    const r = rig({ urgentYieldMaxMs: 60 })
    await r.seeded()
    await r.ask({ op: 'live', visible: true, atOpen: true })
    await settle()
    const yieldTo = r.consumers[0]?.opts?.yieldTo
    expect(typeof yieldTo).toBe('function')
    // a read in flight across tasks (its timeframe's open, held here)
    let release
    const eng = r.core.engine()
    const openTf = eng.openTf
    eng.openTf = () => new Promise((resolve) => { release = resolve })
    const done = (p) => { const s = { v: false }; p.then(() => { s.v = true }); return s }

    // background: the yield returns at once
    r.post({ op: 'read', sym: 'AAA', tf: '15' })
    await settle(2)
    const bg = done(yieldTo())
    await settle(5)
    expect(bg.v).toBe(true)
    release()
    await settle()

    // urgent: the yield waits for it...
    r.post({ op: 'read', sym: 'AAA', tf: '15', urgent: true })
    await settle(2)
    const ur = done(yieldTo())
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(ur.v).toBe(false)
    release()                                                          // ...and resumes once it is answered
    await new Promise((resolve) => setTimeout(resolve, 15))
    expect(ur.v).toBe(true)

    // ...at most urgentYieldMaxMs per slice
    r.post({ op: 'read', sym: 'AAA', tf: '15', urgent: true })
    await settle(2)
    const t0 = Date.now()
    await yieldTo()
    expect(Date.now() - t0).toBeGreaterThanOrEqual(50)
    release()
    eng.openTf = openTf
    r.core.close()
  })

  it('O4 liveTiming: when the feed was asked and started, by what, and the overlay\'s through', async () => {
    const r = rig()
    await r.seeded()
    await r.ask({ op: 'live', visible: true, atOpen: true, openedAt: r.clock.t - 1500 })
    const t = await r.ask({ op: 'liveTiming' })
    expect(t.gate).toMatchObject({ openedAt: r.clock.t - 1500, askedAt: r.clock.t, askAtOpen: true, startedAt: r.clock.t, startedBy: 'page-open' })
    expect(t.through).toBeNull()                                       // no minute applied yet
    expect(t.running).toBe(true)
    expect(Array.isArray(t.catchUps)).toBe(true)
    r.core.close()
  })
})
