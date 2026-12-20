// @vitest-environment node
// (diagnostics, 2026-12-19, perf/device-read-timing) THE WORKER'S HALF OF AN OP'S TIMES: every answer carries `tm`, stamped
// on the worker's clock (opClock: performance.timeOrigin + now, the page's clock too), so the page can split a read's time
// (client.opTimes).
//   WT1 a read: r (taken) <= s (serve began) <= o (opens done) <= e (read done) <= p (posted), each stamped once
//   WT1b the same for a read asked with `piece: true` that a held file answers (production asks so)
//   WT2 any other op: r and p only
//   WT3 the answer itself is unchanged by the stamps
import { describe, it, expect, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { createWorkerCore, opClock } from './workerCore'
import { memoryIO } from './io'
import { seedPackOf, synthBars } from './testing/fixtures'

const sha = (b) => createHash('sha256').update(b).digest('hex')
const BASE = 'https://x.test/seed/'
const MANIFEST = `${BASE}latest.json`
const ASOF = '2026-11-27'
const BUILD = '20261128T0131Z'
const settle = async (n = 60) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)) }
const rowsThrough = (day, n, seed) => {
  const [y, m, d] = day.split('-').map(Number)
  const last = Date.UTC(y, m - 1, d, 21, 0) / 1000 - 300
  return synthBars(n, { step: 300, seed, t0: last - (n - 1) * 300 })
}
function site() {
  const pack = seedPackOf({ AAA: rowsThrough(ASOF, 300, 3) }, { tf: '5', build: BUILD, asof: ASOF })
  return { manifest: { v: 1, kind: 'ffseed', build: BUILD, tfs: { '5': { url: `${BUILD}/5.ffs`, bytes: pack.length, sha256: sha(pack) } } }, packs: { [`${BUILD}/5.ffs`]: pack } }
}
function tab(stamp) {
  const s = site()
  const fetchFn = vi.fn(async (url) => {
    const u = String(url)
    if (u === MANIFEST) return new Response(JSON.stringify(s.manifest))
    const name = u.slice(BASE.length)
    return s.packs[name] ? new Response(s.packs[name]) : new Response('nope', { status: 404 })
  })
  const clock = { t: Date.UTC(2026, 10, 28, 2, 0) }
  const posted = []
  const waits = []
  const core = createWorkerCore({
    tabId: 'A', makeIO: async () => memoryIO(new Map()), fetchFn, post: (m) => posted.push(m), now: () => clock.t,
    engineOpts: { now: () => clock.t }, jitterMs: 600_000, random: () => 0.5,
    wait: (ms) => new Promise((resolve) => { waits.push({ ms, resolve }) }), ...(stamp ? { stamp } : {}),
  })
  let n = 0
  const send = async (msg) => { const id = `A${++n}`; await core.onMessage({ ...msg, id }); return posted.find((m) => m.id === id) }
  const ingest = async () => { await send({ op: 'ingest', manifestUrl: MANIFEST }); await settle(); for (const w of waits.splice(0)) w.resolve(); await core.ingesting() }
  return { core, send, ingest }
}

describe('the worker stamps each op', () => {
  it('WT1 a read: taken, serve, opens done, read done, posted: in order, each once', async () => {
    let k = 0
    const stamp = vi.fn(() => ++k)
    const A = tab(stamp)
    await A.ingest()
    const before = k
    const m = await A.send({ op: 'read', sym: 'AAA', tf: '5', urgent: true })
    expect(m.res?.t?.length, 'NON-VACUITY: the pack answers').toBeGreaterThan(0)
    const { r, s, o, e, p } = m.tm
    expect([r, s, o, e, p].every(Number.isFinite)).toBe(true)
    expect(r).toBe(before + 1)
    expect([s, o, e, p]).toEqual([r + 1, r + 2, r + 3, r + 4])
    expect(k - before, 'five stamps for one read').toBe(5)
    A.core.close()
  })

  it('WT1b a read asked with `piece: true` that a held file answers: its read end is stamped too', async () => {
    let k = 0
    const A = tab(() => ++k)
    await A.ingest()
    const m = await A.send({ op: 'read', sym: 'AAA', tf: '5', urgent: true, piece: true })
    expect(m.res?.t?.length, 'NON-VACUITY: the held pack answers').toBeGreaterThan(0)
    expect(Number.isFinite(m.tm.e)).toBe(true)
    expect(m.tm.o < m.tm.e && m.tm.e < m.tm.p).toBe(true)
    A.core.close()
  })

  it('WT2 any other op: taken and posted only', async () => {
    let k = 0
    const A = tab(() => ++k)
    const m = await A.send({ op: 'absent' })
    expect(m.ok).toBe(true)
    expect(Object.keys(m.tm).sort()).toEqual(['p', 'r'])
    expect(m.tm.p).toBeGreaterThan(m.tm.r)
    A.core.close()
  })

  it('WT3 the answer is the same with the default clock, and the clock is the shared one', async () => {
    const A = tab(null)
    await A.ingest()
    const m = await A.send({ op: 'read', sym: 'AAA', tf: '5' })
    expect(m.ok).toBe(true)
    expect(m.res.t.length).toBe(300)
    const t = opClock()
    expect(Math.abs(t - (performance.timeOrigin + performance.now()))).toBeLessThan(50)
    expect(m.tm.p).toBeGreaterThanOrEqual(m.tm.r)
    A.core.close()
  })
})
